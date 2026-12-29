/** The Notes product's domain: two services and their MCP tools, written the way a BYO app writes them. */
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { newId } from "../../src/db/ids";
import { createdByFields, inTenant, inTransaction, tenantRow } from "../../src/domain/context";
import { notFound } from "../../src/domain/errors";
import { recordEvent } from "../../src/domain/events";
import { assertCan } from "../../src/domain/policy";
import { service } from "../../src/domain/service";
import { createTenantDeletion } from "../../src/domain/tenant-deletion";
import { serviceTool } from "../../src/mcp/tool";
import { notes } from "./schema";

const noteColumns = { id: notes.id, title: notes.title, body: notes.body, status: notes.status, parentId: notes.parentId, createdByName: notes.createdByName };

export const createNote = service(
  z.object({ title: z.string().trim().min(1).max(200), body: z.string().max(5000).default(""), parentId: z.string().optional() }),
  async (ctx, input) => {
    assertCan(ctx, "note:write");
    return inTransaction(ctx, async (tx) => {
      if (input.parentId) {
        const [parent] = await tx.db.select({ id: notes.id }).from(notes).where(tenantRow(tx, notes, input.parentId));
        if (!parent) throw notFound("note", input.parentId);
      }
      const [note] = await tx.db
        .insert(notes)
        .values({ id: newId("n"), tenantId: tx.tenant.id, ...input, ...createdByFields(tx.actor) })
        .returning(noteColumns);
      await recordEvent(tx, { action: "note.created", entityType: "note", entityId: note!.id, summary: `drafted "${note!.title}"`, data: { parentId: input.parentId ?? null } });
      return note!;
    });
  },
);

export const publishNote = service(z.object({ noteId: z.string() }), async (ctx, { noteId }) => {
  assertCan(ctx, "note:publish");
  return inTransaction(ctx, async (tx) => {
    const [note] = await tx.db.update(notes).set({ status: "published" }).where(tenantRow(tx, notes, noteId)).returning({ ...noteColumns, createdById: notes.createdById });
    if (!note) throw notFound("note", noteId);
    await recordEvent(tx, { action: "note.published", entityType: "note", entityId: noteId, summary: `published "${note.title}"`, data: { draftedBy: note.createdById } });
    return note;
  });
});

export const listNotes = service(z.object({ status: z.enum(["draft", "published"]).optional() }), async (ctx, { status }) => {
  assertCan(ctx, "notes:read");
  return ctx.db.select(noteColumns).from(notes).where(and(inTenant(ctx, notes), status ? eq(notes.status, status) : undefined));
});

/** Wakes one agent, by name of its id: an event addressed to it, which no one else needs to see. */
export const nudge = service(z.object({ toAgentId: z.string(), again: z.boolean().default(false) }), async (ctx, { toAgentId, again }) => {
  assertCan(ctx, "note:write");
  await inTransaction(ctx, (tx) => recordEvent(tx, { action: "note.nudged", entityType: "agent", entityId: toAgentId, summary: "is waiting for your draft", data: { toAgentId, again } }));
  return { nudged: toAgentId };
});

/** What a deleted notebook takes with it. */
export const deletion = createTenantDeletion({
  action: "notebook:delete",
  tables: [{ table: notes, column: notes.tenantId }],
  counts: async (ctx) => ({ notes: (await ctx.db.select({ id: notes.id }).from(notes).where(inTenant(ctx, notes))).length }),
});

export const NOTE_TOOLS = [
  serviceTool({ name: "create_note", title: "Create note", description: "Draft a note. A person publishes it.", service: createNote, key: "note" }),
  serviceTool({ name: "list_notes", title: "List notes", description: "Notes in this notebook.", readOnly: true, service: listNotes, key: "notes" }),
];
