import { and, eq, inArray, or, sql } from "drizzle-orm";

import type { Ctx } from "../domain/context";
import { liveAgent } from "../domain/liveness";
import { product, type RoutedEvent } from "../product";
import { agents, watches, webhookDeliveries, webhooks } from "../schema";

export type { RoutedEvent };

/** Which topics an event belongs to; a listener gets it if it subscribes to any of them. */
export function topicsOf(action: string): readonly string[] {
  return product().events.topicsOf(action);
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
 * Why `listener` hears `event`, or nothing when it does not: a product's direct reasons (an answer
 * to its own question), an object it watches, a sticky watch (a task it handed off), or, with scope
 * "all", any event in its topics. An agent never hears about its own actions.
 */
export function reasonsFor(event: RoutedEvent, listener: Listener, watching: Watching, actorAgentId: string | null): string[] {
  if (listener.agentId === actorAgentId) return [];
  const routing = product().events;
  const matching = topicsOf(event.action).filter((topic) => listener.topics.includes(topic));
  const inTopics = matching.length > 0;
  const reasons = new Set<string>(routing.direct?.(event, listener.agentId, inTopics) ?? []);
  for (const key of concerns(event)) {
    const followed = watching.get(`${key.type}|${key.id}`);
    if (!followed) continue;
    const sticky = routing.stickyWatchReasons?.[followed];
    if (sticky) reasons.add(sticky);
    if (inTopics) reasons.add(key.reason);
  }
  if (inTopics && reasons.size === 0 && listener.scope === "all") {
    for (const reason of routing.scopeAllReasons?.(matching) ?? ["workspace"]) reasons.add(reason);
  }
  return [...reasons];
}

/** Indexes watch rows (`type`, `id`, `reason`) as `reasonsFor` reads them. */
export function watchingOf(rows: readonly { type: string; id: string; reason: string }[]): Map<string, string> {
  return new Map(rows.map((row) => [`${row.type}|${row.id}`, row.reason]));
}

/**
 * Writes the outbox: one delivery per (active webhook of a live agent, event it hears), in the
 * caller's transaction. Returns how many were queued, so the caller knows to wake the dispatcher
 * once the transaction commits. An agent whose access lapsed hears nothing until it is renewed.
 */
export async function enqueueDeliveries(ctx: Ctx, rows: readonly RoutedEvent[]): Promise<number> {
  const routable = rows.filter((row) => topicsOf(row.action).length > 0);
  if (routable.length === 0) return 0;

  const hooks = await ctx.db
    .select({ id: webhooks.id, agentId: webhooks.agentId, topics: webhooks.topics, scope: webhooks.scope })
    .from(webhooks)
    .innerJoin(agents, and(eq(agents.tenantId, webhooks.tenantId), eq(agents.id, webhooks.agentId)))
    .where(and(eq(webhooks.tenantId, ctx.tenant.id), eq(webhooks.status, "active"), liveAgent()));
  if (hooks.length === 0) return 0;

  const keys = routable.flatMap(concerns);
  const watched = keys.length
    ? await ctx.db
        .select({ agentId: watches.agentId, type: watches.entityType, id: watches.entityId, reason: watches.reason })
        .from(watches)
        .where(
          and(
            eq(watches.tenantId, ctx.tenant.id),
            inArray(
              watches.agentId,
              hooks.map((hook) => hook.agentId),
            ),
            or(...keys.map((key) => sql`(${watches.entityType} = ${key.type} and ${watches.entityId} = ${key.id})`)),
          ),
        )
    : [];
  const watchingByAgent = new Map<string, Map<string, string>>();
  for (const hook of hooks) watchingByAgent.set(hook.agentId, watchingOf(watched.filter((row) => row.agentId === hook.agentId)));
  const actorAgent = ctx.actor.type === "agent" ? ctx.actor.id : null;

  const deliveries = routable.flatMap((event) =>
    hooks.flatMap((hook) => {
      const reasons = reasonsFor(event, hook, watchingByAgent.get(hook.agentId) ?? new Map(), actorAgent);
      return reasons.length ? [{ tenantId: ctx.tenant.id, webhookId: hook.id, eventId: event.id, reasons }] : [];
    }),
  );
  if (deliveries.length === 0) return 0;
  await ctx.db.insert(webhookDeliveries).values(deliveries).onConflictDoNothing();
  return deliveries.length;
}
