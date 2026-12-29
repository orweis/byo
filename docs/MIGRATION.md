# Moving Phean and NewsDelta onto BYO

Both products already run the BYO architecture. NewsDelta is a fork of Phean: 43 shared files are byte-identical and about 60 more differ only in product nouns (see [FEATURES.md](FEATURES.md)). Moving them onto `@byo/core` deletes that duplication. Neither product changes behaviour.

This plan is written so each step ships on its own, with `pnpm check` and `pnpm test:e2e` green after every PR.

## What has been shown already

The checks below run against the real repositories, not a sketch.

- **The schemas are compatible.** Each product's own tables were combined with `@byo/core/schema` and drizzle-kit was run against the product's committed migration history. The generated diffs are in [`docs/migration/`](migration/).
  - **Phean** (`2d0e194`, 34 migrations, 57 tables) needs one additive statement, [`ALTER TYPE actor_type ADD VALUE 'system'`](migration/phean-0035_byo_core.sql). The other framework tables, `workspace_deletions` included, are already Phean's, column for column and index for index.
  - **NewsDelta** (`d72e763`) needs [additive DDL only](migration/newsdelta-0002_byo_core.sql): the tables and columns for two-factor, `watches`, `realtime_streams`, `document_blobs`, `workspace_deletions`, `webhooks.scope` and `missing_header_names`, `webhook_deliveries.for_agents`, `agents.last_active_day`, `session.signed_in_at`, and the `system` auth kind. Plus one data fix: `UPDATE webhooks SET scope = 'all'`, because NewsDelta has no watches and its webhooks hear the whole newsroom.
  - Both full histories, with these files at the end, apply cleanly to an empty Postgres (PGlite), and drizzle-kit then finds nothing left to generate.
- **Event routing is the same for Phean.** Phean's `routeEvent` and the framework's, given the config in Phase 1, were run on 300,000 random events covering all 99 of Phean's actions, with random watches, topics, scopes and sub-agents. They never disagreed on a reason, a recipient or a named sub-agent.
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
- **The behaviour is covered by tests.** `@byo/core` runs 85 tests on in-memory PGlite through its "Notes" fixture product. They cover keys, OAuth approval and renewal, an approver leaving, sub-agents (issued, header-named and `actingAs`), routing and signed dispatch, tenant isolation, and the MCP endpoint end to end, including Read-level tool lists refusal at another tenant's URL, webhook setup, skills, join addresses, tenant deletion and the cron guard.

## How the products consume BYO

- **The dependency.** Phean is a public repository that people install and host themselves, and this one is private, so a git dependency would break `pnpm install` for them, for CI and for Vercel. Before Phase 1, either publish `@byo/core` to npm (preferred: real versions, and this repository can stay private), or make this repository public and depend on `"github:orweis/byo#<tag>&path:/packages/core"`, which pnpm installs correctly. Going public first needs a pass over these documents, which describe NewsDelta's internals, and NewsDelta is private.
- **TypeScript source.** BYO ships TypeScript source, not built JavaScript. Add `transpilePackages: ["@byo/core"]` to `next.config.ts`. Vitest and tsx read the source directly.
- **One config module.** Each product adds `src/byo.ts`, which calls `defineProduct({...})` (see [PRODUCT-CONFIG.md](PRODUCT-CONFIG.md)). Server entry points import it: route files, `server/actions.ts`, scripts, and the vitest `setupFiles`.
- **Local development across repos.** Set `"@byo/core": "link:../byo/packages/core"` while changing both sides, and never commit it.

## Phases

### Phase 0: release BYO 0.2 (this repository)

- [x] Extract the core: db, schema, domain kernel, agents, policy, events, webhooks, MCP, auth, Next adapters, storage, testing.
- [x] Take in what Phean changed in the shared base up to `2d0e194`.
- [x] Produce the schema-compatibility diffs for both products.
- [x] CI runs `pnpm check` and the site build.
- [ ] Make the package installable by the public (see above), create `main`, and tag `v0.2.0`.

### Phase 1: Phean adopts the kernel (no behaviour change)

Phean goes first because BYO's tables are already Phean's tables. Each step is one PR that can be reverted alone. Land the open PRs that touch the same files first: agent emails (#120) changes `domain/agents.ts`, `domain/webhooks.ts` and `webhooks/*`, and turning Messages off (#118) changes `mcp/tools.ts`. Once #120 is merged, its general part (email as a second way to deliver events) comes into BYO before step 5.

While Phase 1 is under way, a fix to a file that has not moved yet goes to Phean and to BYO in the same week. A file that has moved is fixed only in BYO.

1. **Dependency, `src/byo.ts` and a parity test.** No runtime change. The config is filled from today's constants:
   - `actions` and `permissions` from `lib/permissions.ts`, plus `system: []`. `readAction: "workspace:read"`, `writeAction: "task:write"`.
   - `events.topicsOf` from `webhooks/routing.ts`; `related` from `concerns`, without the object itself; `unwatchActions: ["memory.forgotten"]`; `stickyWatchReasons: { handoff: "handed_off_by_you" }`.
   - `events.direct`: `asked_by_you` for answers in the listener's topics, `your_comms_account` for comms events that name it.
   - `events.addressed`: `task.handed_off` and `task.handoff_retried` (`handed_to_you`), `agent_message.sent` (`messaged_you`), `queue.plan_requested` (`plan_queue`), `queue.work_ready` (`queue_work`), `usage.report_due` (`report_usage`).
   - `events.quietActions` from `WAKE_ACTIONS`; `events.routineNote` from the retry text in `webhooks/routines.ts`.
   - `agents.openClaims` from the claimed-task count; `invites` from the `phi_` tokens in `domain/invite-tokens.ts`.
   - The parity test runs both `routeEvent`s on random events, as above, until step 5 deletes Phean's.
2. **Schema.** `db/schema/auth.ts` and the framework tables of `db/schema/domain.ts` and `backoffice.ts` become `@byo/core/schema`. `pnpm db:generate` must produce exactly [`phean-0035_byo_core.sql`](migration/phean-0035_byo_core.sql), under the next free number (0034 is taken by #120, which adds only tables of its own). `workspaceDeletions` is `tenantDeletions` in BYO; re-export it under the old name.
3. **Database and kernel.**
   - `db/{client,url,pglite,migrate,columns,raw,fts,health}.ts` become `@byo/core/db`. `newId` takes any prefix there, so Phean keeps its `IdPrefix` type in a one-line wrapper.
   - `domain/{service,errors,context,policy,agent-liveness}.ts`, `rate-limit.ts` and `cron.ts` become BYO's. `lib/permissions.ts` stays, as the source of the matrix.
   - `pipelineContext(ctx, name)` becomes `systemAgentContext(ctx, { key: "pipelines", name: "Pipelines", actAs: name })`, which finds the rows already in production. Phean's own `systemContext` (an unsaved pipelines actor) stays in `pipeline-engine.ts`: BYO's function of that name is a different thing.
4. **Agents and auth.** The step with the most risk, so it ships alone.
   - `domain/agents.ts` becomes `@byo/core/domain`. Handing over claims on reconnecting stays Phean's, behind `assertCanTransferClaims`.
   - `auth/{auth,oauth,clients,consent,two-factor,reauth,signed-in-at}.ts` become `@byo/core/auth`, built with `lazyAuth(lazyDb, appUrl, { plugins: [nativeSignIn(), pushDeviceSessions(lazyDb)], onPasswordReset, onAccountCreated, onProviderSignIn, onTenantCreated })`. The listeners carry today's analytics.
   - `session.ts` and `workspaces.ts` are rebuilt on `createWebRuntime`, with the backoffice's audit and two-factor rule in `onPlatformAccess`.
   - `domain/workspace-deletion.ts` becomes `createTenantDeletion` with `WORKSPACE_TABLES`; the confirmation email moves to `onDeleted`. Its test that every tenant table is listed stays.
5. **Events and webhooks.** `domain/events.ts`, `domain/webhooks.ts` and `webhooks/*` become BYO's. `onRecorded` calls `enqueuePushes` and `signalQueues`. `taskActivity` and `runActivity` stay in Phean. `realtime/stream.ts` stays too, and reads `loadFollows` and `routeEvent` from BYO.
6. **MCP.** `mcp/{tool,handler,links,skills}.ts` become `@byo/core/mcp`.
   - `TOOLS` becomes `[...coreTools({ whoami, exclude }), ...PHEAN_TOOLS]`. Snapshot `tools/list` for each access level before and after: names, schemas and descriptions must match, since agents' prompts and skills rely on them. Where Phean's wording is richer, exclude the core tool and keep Phean's.
   - `onToolCall` feeds `scheduleToolCount` and the analytics events. `skills` serves `skills/`.
   - `mcp/guest.ts` stays in Phean.
7. **Routes and the database boundary.** Route files use the factories. `server/entry.ts` keeps its role, `actions.ts` becomes `web.tenantAction`, and `eslint.config.mjs` spreads `byoBoundaries()`. `next.config.ts` adds `transpilePackages` and keeps its file tracing.
8. **Tests.** `tests/support` re-exports `@byo/core/testing`. Suites change only their imports; one that needs another change marks a change of behaviour, to be settled in review.

About 5,000 lines of Phean's server code go, out of 26,000. The product itself (tasks, goals, pipelines, queues, messaging, push, backoffice) stays where it is.

**Before each merge:** `pnpm check`, `pnpm test:e2e`, and on the preview: sign in, connect a new agent, reconnect an old one, receive a signed webhook. **After it:** an agent connected before the release still works without approving again, and the webhook failure rate in the backoffice is flat for a day. **Going back:** revert the PR. No step changes stored data, and the one schema change is an unused enum value the old code ignores.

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
| Agent messaging and guest agents (`domain/agent-messaging.ts`, `mcp/guest.ts`, the classifier) | Phean | `@byo/core/messaging`: the outbox, invites, retention and rules. The classifier's models stay optional, since they need a native runtime and model files. The most useful module for a new product |
| Push notifications (`server/push`) | Phean | `@byo/core/push`, on `onRecorded`, with the product choosing which events reach people |
| Usage reports and limits (`report_usage`, `lib/usage.ts`) | Phean | `@byo/core/usage`, once separated from tasks and queues |
| Backoffice | Phean | `@byo/core/backoffice`: tenants, agents, health and audit over the framework's tables, with the product adding its own counts |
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
| `next` major versions differ between products (Phean 16.5.0, NewsDelta 16.4.4) | `next` is an optional peer `>=16.4`. Align both before Phase 2 |
| Better Auth plugin set fixed by BYO | BYO pins the versions Phean uses (1.7.29) and takes more plugins through `AuthOptions.plugins`. NewsDelta upgrades in Phase 2 |
| Behaviour drift during the swap | Each product's existing suites stay unchanged and must pass after each step |
| Phean keeps moving while it migrates | Eight small PRs in order, no long-lived branch, and the rule on where a fix goes |
| Process-wide product config | One deployment is one product. Tests set it in `setupFiles`. `product()` throws a clear error when an entry point forgot to import `src/byo.ts` |
