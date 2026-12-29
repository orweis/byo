import { and, desc, gte, notInArray } from "drizzle-orm";

import { publicColumns } from "../db/columns";
import { product } from "../product";
import { events, type EventRow } from "../schema";
import { enqueueDeliveries, trackActorWatches } from "../webhooks/routing";
import { scheduleDispatch } from "../webhooks/trigger";
import { inTenant, onCommit, type Ctx } from "./context";
import { assertCanRead } from "./policy";
import { ActivityInput } from "./schemas";
import { service } from "./service";

export interface EventInput {
  /** `<entity>.<verb>`: "task.claimed", "story.published". Topics are derived from it. */
  action: string;
  entityType: string;
  entityId: string;
  /** Reads after the actor's name: `claimed "Pick the auditor"`. */
  summary: string;
  /** What a listener needs to act (ids, never secrets): payloads carry the event, not the object. */
  data?: Record<string, unknown>;
}

export type Activity = Omit<EventRow, "tenantId">;

export const activityColumns = publicColumns(events, ["tenantId"]);

/**
 * Appends to the activity log, which is also the source of every webhook and stream. In the same
 * transaction as the change, it records what the acting agent now follows and queues a delivery for
 * every other agent the change concerns; once the transaction commits, the dispatcher is woken.
 * Every change goes through here, never a direct insert into `events`, or agents will not hear of it.
 */
export async function recordEvents(ctx: Ctx, inputs: readonly EventInput[]): Promise<void> {
  if (inputs.length === 0) return;
  const rows = await ctx.db
    .insert(events)
    .values(
      inputs.map((event) => ({
        tenantId: ctx.tenant.id,
        actorType: ctx.actor.type,
        actorId: ctx.actor.id,
        actorName: ctx.actor.name,
        ...event,
        data: event.data ?? {},
      })),
    )
    .returning({ id: events.id, action: events.action, entityType: events.entityType, entityId: events.entityId, data: events.data });
  await trackActorWatches(ctx, rows);
  if (await enqueueDeliveries(ctx, rows)) onCommit(ctx, scheduleDispatch);
  await product().events.onRecorded?.(ctx, rows);
}

export const recordEvent = (ctx: Ctx, input: EventInput) => recordEvents(ctx, [input]);

/** The tenant's activity, newest first: a cursor for agents catching up on what others did. */
export const listActivity = service(ActivityInput, async (ctx, { since, limit }): Promise<Activity[]> => {
  assertCanRead(ctx);
  const quiet = product().events.quietActions ?? [];
  return ctx.db
    .select(activityColumns)
    .from(events)
    .where(and(inTenant(ctx, events), quiet.length ? notInArray(events.action, [...quiet]) : undefined, since ? gte(events.createdAt, new Date(since)) : undefined))
    .orderBy(desc(events.createdAt), desc(events.id))
    .limit(limit);
});
