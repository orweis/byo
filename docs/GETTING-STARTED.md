# Getting started: build a BYO product

This guide builds **Notes**, the smallest BYO product. Agents draft notes over MCP and people publish them. The same code is the framework's test fixture, in [`packages/core/tests/fixture`](../packages/core/tests/fixture), so every step here is exercised by `pnpm test`.

## 1. Start a Next.js app and add BYO

```bash
pnpm create next-app notes --ts --app
cd notes
pnpm add "@byo/core@github:orweis/byo#path:/packages/core" better-auth@1.7.29 @better-auth/mcp@1.7.29 \
  @better-auth/oauth-provider@1.7.29 @better-auth/cimd@1.7.29 drizzle-orm@0.45.4 @electric-sql/pglite pg \
  mcp-handler@2.5.0 @modelcontextprotocol/server@2.4.0 @vercel/functions zod
pnpm add -D drizzle-kit@0.31.11 vitest @modelcontextprotocol/client@2.4.0
```

Next compiles BYO's TypeScript source:

```ts
// next.config.ts
export default { transpilePackages: ["@byo/core"] };
```

## 2. Define the product

Write `src/byo.ts` and import it from every server entry point. Its contents are [`tests/fixture/product.ts`](../packages/core/tests/fixture/product.ts): the matrix, the events routing, and links. Every field is described in [PRODUCT-CONFIG.md](PRODUCT-CONFIG.md).

The one rule to design first is **which actions are human-only**. In Notes, `note:publish` is held by `owner`, `admin` and `member`, and by no agent role. That makes "the agent proposes, the human disposes" a server-side guarantee.

## 3. Add your tables

```ts
// src/server/db/schema.ts
export * from "@byo/core/schema";          // auth, agents, events, watches, webhooks, ...
import { createdBy, tenantId, timestamps } from "@byo/core/schema";

export const notes = pgTable("notes", {
  id: text("id").primaryKey(),
  tenantId: tenantId(),                    // cascade-deleted with the tenant
  title: text("title").notNull(),
  status: text("status", { enum: ["draft", "published"] }).notNull().default("draft"),
  ...createdBy,
  ...timestamps,
}, (t) => [unique("notes_tenant_id_uq").on(t.tenantId, t.id)]);
```

```ts
// src/server/db/client.ts
import { createDatabase } from "@byo/core/db";
import * as schema from "./schema";
export const { getDb, lazyDb } = createDatabase(schema);
```

Run `pnpm drizzle-kit generate` to write the framework's tables and yours into `drizzle/`. Then run `migrateDatabase(url)` on deploy. A pooled Neon URL is fine: migrations go over the database's direct address.

## 4. Write services

```ts
export const publishNote = service(z.object({ noteId: z.string() }), async (ctx, { noteId }) => {
  assertCan(ctx, "note:publish");                       // people only
  return inTransaction(ctx, async (tx) => {
    const [note] = await tx.db.update(notes).set({ status: "published" })
      .where(tenantRow(tx, notes, noteId)).returning();  // another tenant's id matches nothing
    if (!note) throw notFound("note", noteId);
    await recordEvent(tx, { action: "note.published", entityType: "note", entityId: noteId,
      summary: `published "${note.title}"`, data: { draftedBy: note.createdById } });
    return note;
  });
});
```

`recordEvent` writes the activity log. In the same transaction, the agent that drafted the note gets a signed webhook with the reason `drafted_by_you`.

## 5. Expose them to agents and to people

```ts
// src/server/mcp.ts
export const mcp = createMcpEndpoint({
  getDb,
  verifyOAuthToken: deploymentVerifier(auth),
  tools: [...coreTools(), serviceTool({ name: "create_note", title: "Create note",
    description: "Draft a note. A person publishes it.", service: createNote, key: "note" })],
  instructions: "You are connected to Notes. Draft notes; people publish them.",
  // Optional: longer guides agents load when a topic comes up, one folder with a SKILL.md each.
  skills: () => loadSkills(path.join(process.cwd(), "skills")),
});

// app/mcp/route.ts and app/mcp/w/[slug]/route.ts
export { mcp as GET, mcp as POST, mcp as DELETE };
export const maxDuration = 300;
```

```ts
// src/server/auth.ts
export const auth = lazyAuth(lazyDb);
// src/server/web.ts
export const web = createWebRuntime({ auth, getDb });
// app/w/[slug]/actions.ts
export const publishNoteAction = web.tenantAction(publishNote, { success: "Published." });
```

These are the routes to add, each a single line:

| Route | Handler |
| --- | --- |
| `app/api/auth/[...all]/route.ts` | `toNextJsHandler(authRouteHandler(auth))` |
| `app/.well-known/oauth-authorization-server/api/auth/route.ts` | `authServerMetadataRoute(auth)` |
| `app/.well-known/oauth-protected-resource/mcp/route.ts` | `auth.handler` |
| `app/.well-known/oauth-protected-resource/mcp/w/[slug]/route.ts` | `tenantResourceMetadata(auth, getDb)` |
| `app/api/health/route.ts` | `healthRoute(getDb)` |
| `app/api/webhooks/dispatch/route.ts` | `webhookDispatchRoute(getDb)`, run by cron every minute |
| `app/mcp/join/[token]/route.ts` and its `.well-known/oauth-protected-resource` twin | The MCP handler and `joinResourceMetadata(auth)`, only for a product with [`invites`](PRODUCT-CONFIG.md#agents-and-invites) |
| `app/oauth/approve/page.tsx` | The approval dialog, through `readConsentRequest`, `approveAgentThen` and `completeConsent`. Phean's dialog is the reference until `@byo/ui` ships it |

## 6. Test like the framework does

```ts
const test = await createTestDb({ schema, migrationsFolder: "drizzle" });
const ws = await seedWorkspace(test.db);                 // Dana (owner), Scout and Closer (agents)
const client = await connectMcpClient(mcp, ws.scout.token);
dataOf(await client.callTool({ name: "create_note", arguments: { title: "Hi" } }));
await expect(publishNote(ws.scout.ctx, { noteId })).rejects.toThrow(/Only a person/);
```

## 7. Let the owner delete a tenant

Better Auth's own organization deletion is switched off, because it knows nothing of agents' tokens, stored files or the record of the deletion. A product lists its tables instead:

```ts
export const deletion = createTenantDeletion({ action: "notebook:delete", tables: [{ table: notes, column: notes.tenantId }] });
// The owner types the name and proves who they are; the service deletes everything in one transaction.
await deletion.deleteTenant(ctx, input, { reauth: reauthWith(auth, getDb(), { headers }), signedInAt, clientAddress: clientAddressOf(headers) });
// In a test: a new table must say whether a tenant owns its rows.
expect(unclassifiedTenantTables(schema, { tables: [{ table: notes, column: notes.tenantId }] })).toEqual([]);
```

Call `clearPendingTenantBlobs(getDb())` from a cron route, so files whose deletion failed are tried again.

## 8. Connect an agent

In Claude Code:

```bash
claude mcp add --transport http notes https://notes.example.com/mcp
```

Claude Code opens the approval dialog. The person picks a name, a level and a lifetime, and the agent is connected. For a bot that can't open a browser, an owner issues a fixed key from the Agents page instead.
