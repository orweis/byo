/**
 * The Notes product: what a BYO app writes to configure the framework. In an app this is `src/byo.ts`,
 * imported by every server entry point (routes, server actions, scripts).
 */
import { and, inArray } from "drizzle-orm";

import { defineProduct } from "../../src/product";
import { CORE_ACTIONS } from "../../src/lib/permissions";
import { inTenant } from "../../src/domain/context";
import { notes } from "./schema";

export const ACTIONS = [...CORE_ACTIONS, "notes:read", "note:write", "note:publish"] as const;
const CONTRIBUTE = ["notes:read", "note:write"] as const;

export const NOTES = defineProduct({
  name: "Notes",
  id: "notes",
  version: "0.0.1",
  tokenPrefix: "nts_",
  headerPrefix: "Notes",
  envPrefix: "NOTES",
  tenantNoun: "notebook",
  actions: ACTIONS,
  readAction: "notes:read",
  writeAction: "note:write",
  permissions: {
    owner: ACTIONS,
    admin: ACTIONS,
    // People publish; agents draft. "The agent proposes, the human disposes."
    member: [...CONTRIBUTE, "note:publish", "agent:connect"],
    platform_admin: ["notes:read"],
    agent_read: ["notes:read"],
    agent_write: [...CONTRIBUTE, "agent:delegate", "webhook:manage"],
    agent_admin: [...CONTRIBUTE, "agent:delegate", "webhook:manage", "agent:manage"],
    system: [],
  },
  denials: { "note:publish": "Only a person can publish a note. Ask them to review it in Notes." },
  events: {
    topics: ["notes", "decisions"],
    topicsOf: (action) => [
      ...(action.startsWith("note.") ? ["notes"] : []),
      ...(action === "note.published" ? ["decisions"] : []),
    ],
    watchedEntityTypes: ["note"],
    related: (event) => (typeof event.data.parentId === "string" ? [{ type: "note", id: event.data.parentId, reason: "under_watched_note" }] : []),
    direct: (event, agentId) => (event.action === "note.published" && event.data.draftedBy === agentId ? ["drafted_by_you"] : []),
    describeWatched: async (ctx, _type, ids) => {
      const rows = await ctx.db.select({ id: notes.id, title: notes.title }).from(notes).where(and(inTenant(ctx, notes), inArray(notes.id, [...ids])));
      return new Map(rows.map((row) => [row.id, row.title]));
    },
  },
  paths: {},
  linkOf: (slug, id) => (id.startsWith("n_") ? `/w/${slug}/notes/${id}` : null),
  eventPath: (slug, event) => (event.entityType === "note" ? `/w/${slug}/notes/${event.entityId}` : null),
});
