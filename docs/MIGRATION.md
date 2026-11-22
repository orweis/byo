# Moving Phean and NewsDelta onto BYO

Both products already run the BYO architecture. NewsDelta is a fork of Phean: 43 shared files are byte-identical and about 60 more differ only in product nouns (see [FEATURES.md](FEATURES.md)). Moving them onto `@byo/core` deletes that duplication. Neither product changes behaviour.

This plan is written so each step ships on its own, with `pnpm check` and `pnpm test:e2e` green after every PR.

## What has been shown already

The checks below run against the real repositories, not a sketch.

- **The schemas are compatible.** Each product's own tables were combined with `@byo/core/schema` and drizzle-kit was run against the product's committed migration history. The generated diffs are in [`docs/migration/`](migration/).
  - **Phean** needs one additive statement, [`ALTER TYPE actor_type ADD VALUE 'system'`](migration/phean-0018_byo_core.sql). Every other framework table is already Phean's table, column for column and index for index.
  - **NewsDelta** needs [additive DDL only](migration/newsdelta-0002_byo_core.sql): the tables and column for two-factor, `watches`, `realtime_streams`, `document_blobs`, and `webhooks.scope`. Plus one data fix: `UPDATE webhooks SET scope = 'all'`, because NewsDelta has no watches and its webhooks hear the whole newsroom.
- **Persistent identifiers stay the same.** These are written into stored data, so changing them would break existing deployments. BYO derives each from the product config, and each product keeps its current value:

  | Identifier | Derived from | Phean | NewsDelta |
  | --- | --- | --- | --- |
  | HKDF salt and info for stored webhook secrets | `id` | `phean` | `newsdelta` |
  | OAuth level scopes | `id` | `phean:read` and so on | `newsdelta:read` and so on |
  | Key prefix | `tokenPrefix` | `phn_` | `ndx_` |
  | Header names | `headerPrefix` | `Phean-Signature` and so on | `NewsDelta-Signature` and so on |
  | Environment variables | `envPrefix` | `PHEAN_*` | `NEWSDELTA_*` |
  | The tenant's key in webhook payloads | `tenantNoun` | `workspace` | `newsroom` |
  | The last-tenant cookie | `id`, `tenantNoun` | `phean-workspace` | `newsdelta-newsroom` |

  Existing secrets still decrypt, existing tokens still verify, and existing receivers still find their headers.
- **The behaviour is covered by tests.** `@byo/core` runs 49 tests on in-memory PGlite through its "Notes" fixture product. They cover keys, OAuth approval and renewal, an approver leaving, sub-agents (issued, header-named and `actingAs`), routing and signed dispatch, tenant isolation, and the MCP endpoint end to end, including Read-level tool lists and refusal at another tenant's URL.

## How the products consume BYO

- **The dependency.** Add `"@byo/core": "github:orweis/byo#path:/packages/core&<tag>"`; pnpm supports git subdirectories. Move to a registry (GitHub Packages) once the API settles.
- **TypeScript source.** BYO ships TypeScript source, not built JavaScript. Add `transpilePackages: ["@byo/core"]` to `next.config.ts`. Vitest and tsx read the source directly.
- **One config module.** Each product adds `src/byo.ts`, which calls `defineProduct({...})` (see [PRODUCT-CONFIG.md](PRODUCT-CONFIG.md)). Server entry points import it: route files, `server/actions.ts`, scripts, and the vitest `setupFiles`.
- **Local development across repos.** Set `"@byo/core": "link:../byo/packages/core"` while changing both sides, and never commit it.

## Phases

### Phase 0: release BYO 0.1 (this repository)

- [x] Extract the core: db, schema, domain kernel, agents, policy, events, webhooks, MCP, auth, Next adapters, storage, testing.
- [x] Produce the schema-compatibility diffs for both products.
- [ ] Tag `v0.1.0`.
- [ ] Add CI: `pnpm check` and the site build.

### Phase 1: Phean adopts the kernel (no behaviour change)

Phean goes first because BYO's tables are already Phean's tables. Each step below is one PR.

1. **Dependency and `src/byo.ts`.** Fill the config from today's constants:
   - `ACTIONS` and `PERMISSIONS` from `lib/permissions.ts`, with `readAction: "workspace:read"` and `writeAction: "task:write"`.
   - The `DENIAL_MESSAGES`.
   - `topicsOf`, `concerns`, `reasonsFor` and `WATCH_REASONS` from `webhooks/routing.ts`, which become `events.topicsOf`, `related`, `direct` (`asked_by_you`, `handed_to_you`), `stickyWatchReasons: { handoff: "handed_off_by_you" }` and `unwatchActions: ["memory.forgotten"]`.
   - `describeWatched`, which reads titles from tasks, goals and memories.
   - `linkOf` from `lib/links.ts`, and `eventPath` from `eventUrl` in `webhooks/dispatch.ts`.
2. **Schema.** Replace the framework tables in `db/schema/domain.ts` and all of `db/schema/auth.ts` with `export * from "@byo/core/schema"`. Run `pnpm db:generate`, which must produce exactly [`phean-0018_byo_core.sql`](migration/phean-0018_byo_core.sql), and commit it.
3. **Database and kernel.** Swap in BYO's versions:
   - `db/{client,url,pglite,migrate,columns,raw,fts,ids}.ts` become `@byo/core/db`, with `createDatabase(schema)` giving `getDb` and `lazyDb`.
   - `domain/{service,errors,context,policy,agent-liveness}.ts` become `@byo/core/domain`.
   - Keep `lib/permissions.ts` as the source of the matrix and pass it to `defineProduct`.
4. **Agents and auth.**
   - `domain/agents.ts` becomes `@byo/core/domain`.
   - `server/auth/{auth,oauth,clients,consent,two-factor}.ts` become `@byo/core/auth`. Build the instance with `lazyAuth(lazyDb)` and the verifier with `deploymentVerifier(auth)`.
   - Rebuild `session.ts` and `workspaces.ts` on `createWebRuntime({ auth, getDb })`. Its `requireTenant` is `requireWorkspace`.
5. **Events and webhooks.**
   - `domain/events.ts` (`recordEvents`), `domain/webhooks.ts` and `webhooks/*` become `@byo/core/domain` and `@byo/core/webhooks`.
   - `tests/skills.test.ts` keeps checking `skills/phean-webhooks` against `signPayload`, now imported from BYO.
6. **MCP.**
   - `mcp/tool.ts`, `mcp/handler.ts` and `mcp/links.ts` become `@byo/core/mcp`.
   - Phean's `TOOLS` become `[...coreTools({ whoami: phean extras, exclude: [...] }), ...PHEAN_TOOLS]`.
   - Phean's `whoami` adds `workflow`, `linkTemplate` and `eventsUrl` through the hook.
   - Its `register_webhook` description is richer, so either keep its own by excluding the core tool, or move the richer text into core.
7. **Routes and the database boundary.** The one-line route files use `healthRoute`, `webhookDispatchRoute`, `authRouteHandler`, `authServerMetadataRoute`, `tenantResourceMetadata` and `createMcpEndpoint`.
   - Phean's `src/server/entry.ts` (added 22 Nov) keeps its role. Its bodies call BYO: `databaseReachable` becomes `pingDatabase`, and `dispatchWebhooksNow` becomes `dispatchDue` plus `pruneDeliveries`.
   - `eslint.config.mjs` spreads `byoBoundaries()` in place of its hand-written `DATABASE` rules.
   - `hasSessionCookie`, `getSessionIfReachable`, `ownMemberships` and `personContext` come from the web runtime.
   - `/w` becomes `web.openLastTenant()`, and `lib/last-workspace.ts` becomes `lastTenantCookie`. The cookie name `phean-workspace` is unchanged.
8. **Tests.** `tests/support/db.ts` re-exports `@byo/core/testing`. Keep Phean's suites unchanged: they are the regression net. `isolation`, `policy`, `oauth`, `agents`, `mcp` and `webhooks` must pass untouched apart from imports.

Phean deletes roughly 3,000 lines across `server/{db,domain,auth,mcp,webhooks,storage}` and `lib`.

### Phase 2: NewsDelta adopts the kernel

1. **Dependency and `src/byo.ts`.**
   - `readAction: "newsroom:read"`, `writeAction: "story:write"`, `tenantNoun: "newsroom"`.
   - `events.topics` is `["inbox", "requests", "newsroom", "stories"]`, `watchedEntityTypes: []` and `defaultScope: "all"`.
   - `scopeAllReasons: (topics) => topics.map((t) => "topic:" + t)` keeps today's delivery reasons byte for byte.
2. **Schema.** Replace `db/schema/core.ts` and `auth.ts` with `@byo/core/schema`. Generate, then apply [`newsdelta-0002_byo_core.sql`](migration/newsdelta-0002_byo_core.sql), including the `scope = 'all'` backfill.
3. **The rest.** Follow Phase 1, steps 3 to 8.
4. **Fixes NewsDelta gains for free.** These are already in Phean:
   - One sub-agent per name: `resolveNamedSubagent` reuses an issued sub-agent of the same name.
   - The two-factor challenge after a provider sign-in.
   - Account linking.
   - `tokensNotBefore` checks on renewal.
5. **Watches stay off.** `register_webhook` still works: with no watchable types, routing gives every agent its topics and the `watch` tools are not listed.

### Phase 3: second-pass modules (P1)

These modules are generic but used by only one product today. They move once Phase 2 has landed:

| Module | Today | Extraction |
| --- | --- | --- |
| Realtime WebSocket stream (`server/realtime`, including `endpoint.ts`'s `handleEventStream`) | Phean | `@byo/core/realtime`: `runEventStream` reads `events` through `reasonsFor`, already generic. Leases are in `realtime_streams`. `handleEventStream` becomes the route factory `eventStreamRoute` |
| Questions and decisions (`InputRequest`, `wait_for_answers`, `collect_answers`) | Phean, on `tasks` JSONB | `@byo/core/interactions`: a `requests` table keyed by `(entity_type, entity_id)` so any product object can carry a question, and a Decisions inbox component. The largest piece |
| Resume sessions (`AgentSession`, `isResumeUrl`, `OutsideLink`) | Phean | `@byo/core/lib/sessions` plus UI |
| Documents and the blob store | Phean | `blobStore` is extracted. Next come `documents` with `attachedTo` and its MCP tools |
| Memory (`remember`, `recall`, `forget`) | Phean | Optional module |
| UI primitives (`components/ui/*`, `ActionForm`, `ActionButton`, `Card`, `Popover`, `StatusRegion`, approve-agent dialog, Agents page) | Both, identical or renamed | `@byo/ui`, themed through CSS tokens. Each product keeps its own palette |
| Share links and public pages (`/s/[token]`) | NewsDelta | `@byo/core/sharing` |
| Export (`/w/[slug]/export`) | NewsDelta | `@byo/core/export`: tenant data as JSON, including the framework's tables |
| Digest email | Phean | Optional module over `events` |
| e2e helpers (`e2e/support/*`) | Both | `@byo/core/e2e` |
| Public site kit: `robots.ts`, `sitemap.ts`, JSON-LD (`server/site-schema.ts`), `llms.txt`, a markdown blog with RSS (`server/blog.ts`), and a test that keeps public pages off the database (`tests/site.test.ts`) | Phean (added 20 to 22 Nov) | `@byo/core/site`: builders that take the product's name, URL and pages. Every BYO product needs agent-readable docs (`llms.txt`) and a landing page that survives a database outage |

### Phase 4: new framework features (P2)

See the gaps in [FEATURES.md](FEATURES.md). The ones that matter most for new BYO products:

- **Agent-to-agent messaging.** Today agents coordinate through shared state: claims, handoffs, watches. A direct channel would be an `agent_messages` outbox delivered through the same webhook and stream path.
- **A2A protocol card and endpoint.** Agents in other organizations could find the product and call it.
- **Usage metering per agent and tenant.** A billing hook on `recordEvents` and the MCP handler.
- **Per-tenant and per-agent rate limits** on MCP.
- **A real policy engine behind `can()`.** That needs an async, resource-aware `can(ctx, action, resource)`, which is the Permit.io seam.
- **`create-byo-app`.** It would scaffold the Notes example as a running app.

## Risks and how the plan handles them

| Risk | Mitigation |
| --- | --- |
| Changing a persistent identifier (HKDF salt, scopes, prefixes) by accident | Each is derived from config and tested. The table above is the contract, and changing `id` after launch is documented as breaking |
| Two migration histories over the same tables | Products keep their own `drizzle/`. BYO never ships migrations to products, only schema, and drizzle-kit diffs it. Proven above |
| `next` major versions differ between products (Phean 16.4.6, NewsDelta 16.4.4) | `next` is an optional peer `>=16.4`. Align both before Phase 2 |
| Better Auth plugin set fixed by BYO | BYO pins the plugin set and versions (1.7.17) that both apps use. Products that need more plugins wrap `createAuth` |
| Behaviour drift during the swap | Each product's existing suites stay unchanged and must pass after each step |
| Process-wide product config | One deployment is one product. Tests set it in `setupFiles`. `product()` throws a clear error when an entry point forgot to import `src/byo.ts` |
