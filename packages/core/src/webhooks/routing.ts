import { and, eq, inArray, or, sql } from "drizzle-orm";

import type { Db } from "../db/client";
import type { Ctx } from "../domain/context";
import { liveAgent } from "../domain/liveness";
import { product, type RoutedEvent } from "../product";
import { agents, watches, webhookDeliveries, webhooks } from "../schema";

export type { RoutedEvent };

/** Which topics an event belongs to; a listener gets it if it subscribes to any of them. */
export function topicsOf(action: string): readonly string[] {
  return product().events.topicsOf(action);
}

const addressedReason = (action: string): string | undefined => {
  const addressed = product().events.addressed;
  return addressed && Object.hasOwn(addressed, action) ? addressed[action] : undefined;
};

/**
 * Whether anyone can hear an event: it belongs to a topic, or it is addressed to one agent, which
 * reaches its recipient whatever it subscribes to and so needs no topic. The outbox and any realtime
 * stream both filter by this, never by `topicsOf` alone, or messages would never leave.
 */
export function isRoutable(action: string): boolean {
  return topicsOf(action).length > 0 || addressedReason(action) !== undefined;
}

const isWatched = (type: string) => product().events.watchedEntityTypes.includes(type);

/**
 * The objects an event concerns, each with the reason a watcher of it hears the event: the entity
 * itself when its type is watched (`watching:<type>`), plus whatever the product relates it to.
 */
export function concerns(event: RoutedEvent): { type: string; id: string; reason: string }[] {
  const keys: { type: string; id: string; reason: string }[] = [];
  if (isWatched(event.entityType)) keys.push({ type: event.entityType, id: event.entityId, reason: `watching:${event.entityType}` });
  for (const key of product().events.related?.(event) ?? []) if (isWatched(key.type)) keys.push(key);
  return keys;
}

/**
 * An agent follows what it works on: acting on an object of a watched type makes it a watcher. An
 * `unwatchActions` event (a memory forgotten) ends every watch on its entity.
 */
export async function trackActorWatches(ctx: Ctx, rows: readonly RoutedEvent[]): Promise<void> {
  const ending = new Set(product().events.unwatchActions ?? []);
  const ended = rows.filter((row) => ending.has(row.action));
  for (const row of ended) {
    await ctx.db.delete(watches).where(and(eq(watches.tenantId, ctx.tenant.id), eq(watches.entityType, row.entityType), eq(watches.entityId, row.entityId)));
  }
  if (ctx.actor.type !== "agent") return;
  const touched = rows.filter((row) => isWatched(row.entityType) && !ending.has(row.action));
  if (touched.length === 0) return;
  await ctx.db
    .insert(watches)
    .values(touched.map((row) => ({ tenantId: ctx.tenant.id, agentId: ctx.actor.id, entityType: row.entityType, entityId: row.entityId, reason: "auto" })))
    .onConflictDoNothing();
}

/** What one listening agent (a webhook, or a realtime stream) asked to hear. */
export interface Listener {
  agentId: string;
  topics: readonly string[];
  scope: "related" | "all";
}

/** What an agent follows: `type|id` of each watched object, with why it follows it. */
export type Watching = ReadonlyMap<string, string>;

/**
 * A listener's sub-agents: their names by id, and what they follow for a sticky reason (`type|id` to
 * the sub-agents and the reason each gives). A parent hears how its sub-agents' handoffs go, and
 * events addressed to them by name, since a sub-agent (one sharing its parent's key, especially)
 * rarely listens itself.
 */
export interface Family {
  names: ReadonlyMap<string, string>;
  sticky: ReadonlyMap<string, readonly { agentId: string; reason: string }[]>;
}

const NO_FAMILY: Family = { names: new Map(), sticky: new Map() };

/** A sub-agent an event reached its parent for. */
export interface ForAgent {
  id: string;
  name: string;
}

/** Why a listener hears an event, and which of its sub-agents that was for (empty when it was all its own). */
export interface Routed {
  reasons: string[];
  forAgents: ForAgent[];
}

/**
 * Why `listener` hears `event`, or nothing when it does not: a product's direct reasons (an answer
 * to its own question), an event addressed to it, an object it watches, a sticky watch (a task it
 * handed off), or, with scope "all", any event in its topics. Addressed events and sticky watches
 * also reach it for its sub-agents (`family`), named in `forAgents`. An agent never hears about its
 * own actions, and hears nothing for a sub-agent about what that sub-agent did itself.
 */
export function routeEvent(event: RoutedEvent, listener: Listener, watching: Watching, actorAgentId: string | null, family: Family = NO_FAMILY): Routed {
  if (listener.agentId === actorAgentId) return { reasons: [], forAgents: [] };
  const routing = product().events;
  const matching = topicsOf(event.action).filter((topic) => listener.topics.includes(topic));
  const inTopics = matching.length > 0;
  const reasons = new Set<string>(routing.direct?.(event, listener.agentId, inTopics) ?? []);
  const forAgents = new Set<string>();
  /** A family member's reason, unless that member is the one acting. */
  const forSubagent = (agentId: string, reason: string) => {
    if (agentId === actorAgentId || !family.names.has(agentId)) return;
    reasons.add(reason);
    forAgents.add(agentId);
  };
  const addressed = addressedReason(event.action);
  if (addressed && typeof event.data.toAgentId === "string") {
    if (event.data.toAgentId === listener.agentId) reasons.add(addressed);
    else forSubagent(event.data.toAgentId, addressed);
  }
  for (const key of concerns(event)) {
    const id = `${key.type}|${key.id}`;
    for (const held of family.sticky.get(id) ?? []) forSubagent(held.agentId, held.reason);
    const followed = watching.get(id);
    if (!followed) continue;
    const sticky = routing.stickyWatchReasons?.[followed];
    if (sticky) reasons.add(sticky);
    if (inTopics) reasons.add(key.reason);
  }
  if (inTopics && reasons.size === 0 && listener.scope === "all") {
    for (const reason of routing.scopeAllReasons?.(matching) ?? ["workspace"]) reasons.add(reason);
  }
  return { reasons: [...reasons], forAgents: [...forAgents].sort().map((id) => ({ id, name: family.names.get(id)! })) };
}

/** Just the reasons `routeEvent` gives. */
export function reasonsFor(event: RoutedEvent, listener: Listener, watching: Watching, actorAgentId: string | null, family?: Family): string[] {
  return routeEvent(event, listener, watching, actorAgentId, family).reasons;
}

/** Indexes watch rows (`type`, `id`, `reason`) as `routeEvent` reads them. */
export function watchingOf(rows: readonly { type: string; id: string; reason: string }[]): Map<string, string> {
  return new Map(rows.map((row) => [`${row.type}|${row.id}`, row.reason]));
}

/** What a listening agent follows among the objects some events concern, with its family's sticky follows. */
export interface Follows {
  watching: Watching;
  family: Family;
}

/**
 * Reads, for each of `agentIds` in one tenant, its watches on the objects `rows` concern, and its
 * sub-agents with their sticky follows on them: what `routeEvent` needs to route `rows`.
 */
export async function loadFollows(db: Db, tenantId: string, agentIds: readonly string[], rows: readonly RoutedEvent[]): Promise<Map<string, Follows>> {
  const follows = new Map<string, Follows>();
  if (agentIds.length === 0) return follows;
  const stickyReasons = product().events.stickyWatchReasons ?? {};
  const subagents = await db
    .select({ id: agents.id, name: agents.name, parentAgentId: agents.parentAgentId })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), inArray(agents.parentAgentId, [...agentIds])));
  const keys = rows.flatMap(concerns);
  const watched = keys.length
    ? await db
        .select({ agentId: watches.agentId, type: watches.entityType, id: watches.entityId, reason: watches.reason })
        .from(watches)
        .where(
          and(
            eq(watches.tenantId, tenantId),
            inArray(watches.agentId, [...agentIds, ...subagents.map((agent) => agent.id)]),
            or(...keys.map((key) => sql`(${watches.entityType} = ${key.type} and ${watches.entityId} = ${key.id})`)),
          ),
        )
    : [];
  for (const agentId of agentIds) {
    const names = new Map(subagents.filter((agent) => agent.parentAgentId === agentId).map((agent) => [agent.id, agent.name]));
    const sticky = new Map<string, { agentId: string; reason: string }[]>();
    for (const row of watched) {
      const reason = stickyReasons[row.reason];
      if (!reason || !names.has(row.agentId)) continue;
      const key = `${row.type}|${row.id}`;
      sticky.set(key, [...(sticky.get(key) ?? []), { agentId: row.agentId, reason }]);
    }
    follows.set(agentId, { watching: watchingOf(watched.filter((row) => row.agentId === agentId)), family: { names, sticky } });
  }
  return follows;
}

/**
 * Writes the outbox: one delivery per (active webhook of a live agent, event it hears), in the
 * caller's transaction. Returns how many were queued, so the caller knows to wake the dispatcher
 * once the transaction commits. An agent whose access lapsed hears nothing until it is renewed.
 */
export async function enqueueDeliveries(ctx: Ctx, rows: readonly RoutedEvent[]): Promise<number> {
  const routable = rows.filter((row) => isRoutable(row.action));
  if (routable.length === 0) return 0;

  const hooks = await ctx.db
    .select({ id: webhooks.id, agentId: webhooks.agentId, topics: webhooks.topics, scope: webhooks.scope })
    .from(webhooks)
    .innerJoin(agents, and(eq(agents.tenantId, webhooks.tenantId), eq(agents.id, webhooks.agentId)))
    .where(and(eq(webhooks.tenantId, ctx.tenant.id), eq(webhooks.status, "active"), liveAgent()));
  if (hooks.length === 0) return 0;

  const follows = await loadFollows(ctx.db, ctx.tenant.id, hooks.map((hook) => hook.agentId), routable);
  const actorAgent = ctx.actor.type === "agent" ? ctx.actor.id : null;

  const deliveries = routable.flatMap((event) =>
    hooks.flatMap((hook) => {
      const follow = follows.get(hook.agentId);
      const { reasons, forAgents } = routeEvent(event, hook, follow?.watching ?? new Map(), actorAgent, follow?.family);
      return reasons.length ? [{ tenantId: ctx.tenant.id, webhookId: hook.id, eventId: event.id, reasons, forAgents: forAgents.length ? forAgents : null }] : [];
    }),
  );
  if (deliveries.length === 0) return 0;
  await ctx.db.insert(webhookDeliveries).values(deliveries).onConflictDoNothing();
  return deliveries.length;
}
