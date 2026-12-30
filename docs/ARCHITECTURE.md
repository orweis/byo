# BYO architecture

BYO is a framework for **Bring Your Own agent** SaaS products. In such a product the service holds no model and no connectors: the customer's own agent (Claude Code, Cursor, a bot on a server) connects over remote MCP and does the work. The product provides what the agent cannot carry itself:

- shared, multi-tenant state
- a web interface where people watch, decide and approve
- identity and authorization for both people and agents
- coordination between agents, and a way to wake them when something changes

BYO was extracted from [Phean](https://github.com/orweis/phean), a task and goal ledger for agents, which now runs on it. The rules below were proven there first.

```mermaid
flowchart LR
    subgraph clients [Clients]
        Agent["Agent (Claude Code, Cursor, bot)"]
        Person[Person in a browser]
    end
    subgraph product [A BYO product: one Next.js app]
        Mcp["/mcp, /mcp/w/:slug<br/>createMcpEndpoint"]
        Web["Pages + server actions<br/>createWebRuntime"]
        Auth["/api/auth + /oauth/approve<br/>createAuth"]
        Domain["Product services<br/>service(schema, run)"]
        Core["@byo/core kernel<br/>Ctx · policy · agents · events · webhooks"]
    end
    Db[("Postgres / PGlite")]
    Agent -->|"Bearer OAuth token or fixed key"| Mcp
    Person -->|session cookie| Web
    Person --> Auth
    Mcp --> Domain
    Web --> Domain
    Domain --> Core
    Core --> Db
    Core -.->|"signed webhooks (outbox)"| Agent
```

## The six rules

1. **One domain layer.** Business rules live in services made with `service(schema, run)`. A service validates its own input, checks policy, and writes the change and its event in one transaction. MCP tools (`serviceTool`) and server actions (`tenantAction`) are thin adapters around the same service, so validation, authorization and logging exist exactly once.
2. **The tenant comes from the credential, never from input.** `Ctx = { db, tenant, actor }` is built only from a verified session or a verified agent's row. Every query on tenant data filters through `inTenant(ctx, table)` or `tenantRow(ctx, table, id)`. Composite foreign keys `(tenant_id, id)` make crossing tenants impossible even when a service has a bug.
3. **One policy matrix.** `can(actor, action)` reads the product's `permissions`, and services call `assertCan`. Human decisions are actions that no agent role holds: "the agent proposes, the human disposes" is enforced on the server, not in prompts.
4. **Every agent is a named, revocable identity.** Each credential path resolves to one `agents` row through `liveAgent()`. Revocation, expiry, and an approver leaving the tenant therefore cut an agent off on its very next request. An agent acts at the lowest of three levels: its own, its approver's current grant, and its parent's.
5. **Every change is an event, and events wake agents.** `recordEvents` appends to the activity log and, in the same transaction, records watches and queues webhook deliveries. A committed change always has its notifications, and a rolled-back one never does.
6. **The database stays behind the server layer.** Pages, components and `src/lib` never import the database, the query builder or a driver; `byoBoundaries()` from `@byo/core/eslint` makes that a lint error. A page that needs data calls a service with its tenant `Ctx`. A page or route that needs the database without a tenant uses a bound entry point (`src/server/entry.ts`) or the web runtime (`ownMemberships`, `personContext`). Public pages (landing, docs, blog) never touch the database at all: they read `hasSessionCookie()`, so the public site stays up when the database is down.

## Packages

| Import | What it holds |
| --- | --- |
| `@byo/core/product` | `defineProduct`, the product config. See [PRODUCT-CONFIG.md](PRODUCT-CONFIG.md) |
| `@byo/core/lib` | Client-safe vocabulary: `CORE_ACTIONS`, the last-tenant cookie, roles and agent levels, `grantableLevels`, agent status and lifetimes, `TENANT_SLUG_PATTERN`, `slugify`, dates, `ActionState`, the OAuth consent helpers, two-factor helpers |
| `@byo/core/db` | `createDatabase(schema)` (`getDb`, `lazyDb`, `createDb`), Postgres or PGlite from one `DATABASE_URL`, `migrateDatabase` (one at a time, and past Neon's pooler), `pingDatabase`, `patchOf`, `publicColumns`, `newId(prefix)`, full-text search helpers |
| `@byo/core/schema` | Better Auth's tables plus the framework's: `agents`, `events`, `watches`, `webhooks`, `webhook_deliveries`, `realtime_streams`, `document_blobs`, `workspace_deletions`. Column helpers: `tenantId()`, `timestamps`, `createdBy`, `searchVector` |
| `@byo/core/domain` | `service`, `Ctx`, `inTransaction`/`onCommit`, `inTenant`/`tenantRow`, `DomainError`, `can`/`assertCan`, `recordEvents`, `listActivity`, and the agents services (keys, OAuth approval, renewal and extension, sub-agents, revocation, standing). Also webhooks and watches services, tenants and members, tenant deletion, `systemAgentContext` for engines that work as an agent, and rate limits |
| `@byo/core/auth` | `createAuth` and `lazyAuth`: Better Auth with organizations, an OAuth 2.1 server for MCP (DCR and CIMD), two-factor, account linking, and database rate limits. Also `reauthWith` (proof of identity before something that cannot be undone), `deploymentVerifier`, the approval-dialog helpers (`readConsentRequest`, `completeConsent`), and the metadata routes |
| `@byo/core/mcp` | `defineTool`, `serviceTool`, `createMcpEndpoint` (one server per access level, `actingAs`, per-tenant URLs, join addresses), agent skills (`loadSkills`), `coreTools()`, `withUrls` |
| `@byo/core/webhooks` | Signing (HMAC-SHA256, `t=…,v1=…`), AES-GCM secret storage, SSRF guard, routing, the outbox dispatcher, Claude Code routine Fire URLs |
| `@byo/core/next` | `createWebRuntime`: sessions (`hasSessionCookie` and `getSessionIfReachable` for public and sign-in pages), `requireTenant`, `ownMemberships`, `personContext`, `openLastTenant` for `/w`, `tenantAction` and membership operations. Also `formToInput`, `attempt`, `orNotFound`, and the route factories `healthRoute` and `webhookDispatchRoute`, and `isAuthorizedCron` |
| `@byo/core/eslint` | `byoBoundaries()`: the flat-config rules that keep the database out of pages, components and `src/lib` |
| `@byo/core/storage` | `blobStore(ctx)`: private Vercel Blob, or the database |
| `@byo/core/testing` | `createTestDb`, `seedWorkspace` (an owner and two connected agents), `connectMcpClient`, `dataOf` |

## Request flow

1. **Resolve a context.**
   - *MCP:* the bearer token is either a fixed key with the product's prefix (`authenticateAgentToken`) or an OAuth access token checked locally by `verifyOAuthToken`. In both cases it is resolved through `resolvePrincipal` and `liveAgent()`. A `<Product>-Agent-Name` header, `?agent=` or a per-call `actingAs` turns the principal into a named sub-agent. At `/mcp/w/<slug>`, a credential for another tenant is refused.
   - *Web:* the session cookie identifies the user, and `requireTenant(slug)` resolves the slug against that user's memberships. Non-members get the same 404 as a missing tenant.
2. **Validate** with the service's zod schema. The MCP tool and the form use the same one.
3. **Run the service:** `assertCan`, tenant-scoped queries, `recordEvents`, all in one transaction.
4. **Format.** MCP returns JSON text plus `structuredContent`, with absolute `url`s added by `withUrls`. Server actions return an `ActionState` and revalidate the tenant's pages.

Expected failures are `DomainError`s (`invalid`, `not_found`, `forbidden`, `conflict`). They become MCP `isError` results or inline form messages. Any other error is logged and surfaces only as `internal_error`.

## Agents

| Path | How it works |
| --- | --- |
| OAuth (main path) | The client knows only the URL. It reads the protected-resource metadata, registers itself (DCR, or a CIMD document), and sends the person to `/oauth/approve`. The person picks a name, a tenant, a level (`read`, `write`, `admin`, up to what their role can grant) and a lifetime (1 to 365 days, no "never"). The token is a one-hour JWT bound to the URL the client connected to. Its only claim BYO reads is `agent_id` |
| Fixed key | `<prefix>` plus 256 random bits, shown once and stored as a SHA-256 hash. Write level, no expiry. Owners and admins issue them, for bots that cannot open a browser |
| Reconnecting | The approval dialog lists the person's agents, with who works and how much each holds. Picking one renews that row, so its history and work stay |
| Join address | `/mcp/join/<token>`, for a product with `invites`. The agent connects through someone's invite, and the approval accepts it |
| Sub-agents | One level deep. An agent issues keys for its workers (`create_subagent`), or workers share the parent's credential and name themselves. Revoking the parent revokes them all |

## Events and webhooks

```mermaid
flowchart LR
    Service -->|same transaction| Log[events]
    Log --> Track[trackActorWatches]
    Log --> Route["enqueueDeliveries<br/>reasonsFor(event, listener)"]
    Watches[(watches)] --> Route
    Route --> Outbox[(webhook_deliveries)]
    Service -.->|after commit| Kick[scheduleDispatch]
    Cron[cron every minute] --> Dispatch
    Kick --> Dispatch[dispatchDue: lease, batch, sign]
    Outbox --> Dispatch
    Dispatch -->|"POST, &lt;Product&gt;-Signature"| Agent[agent endpoint]
```

The product decides who hears what through `events` in its config:

- **`topicsOf(action)`** gives an event its topics.
- **`watchedEntityTypes`** says what agents follow. Acting on an object of a watched type makes the agent a watcher.
- **`related`** adds reasons for events about nearby objects ("a task in a goal you watch").
- **`direct`** adds reasons an agent hears an event whatever it watches ("a person answered your question").
- **`stickyWatchReasons`** keeps a watch delivering every later change ("a task you handed off").
- **`addressed`** sends an event to the one agent it names, whatever that agent subscribes to ("a task handed to you").

A sub-agent rarely has a webhook, so its parent hears what is addressed to it and what it follows for a sticky reason. The delivery names the sub-agents in `forAgents`.

A webhook with scope `all` hears everything in its topics. Delivery is at least once and ordered per webhook. Failures back off from 30 seconds up to 6 hours, and a webhook is disabled after 12 failures in a row. Every URL is checked against private addresses at registration and again before each send.

An agent that needs a header it must not see (a receiver's own token) registers with `needsHeaders`. Nothing is sent until a person fills the value in on the agent's webhook page (`configureWebhook`), and the value is never shown again.

## Storage

Postgres is the only store: Neon in production, PGlite on disk locally, PGlite in memory in tests. One `DATABASE_URL` picks the driver. Products own their migrations: they re-export `@byo/core/schema` from their schema index, and drizzle-kit writes the framework's DDL into their `drizzle/` folder alongside their own tables. Nothing opens the database at import time, so `next build` runs without one.

Migrations hold a session-level lock, so two deploys never migrate at once. Neon's pooler can keep that session, and the lock, after the deploy has gone, so `migrateDatabase` connects to the database's direct address whatever URL it is given.

## Design decisions

- **Configuration, not inheritance.** A product is a config object plus its own services and tools. The framework never asks a product to subclass anything.
- **TypeScript source as the package.** BYO ships TypeScript and the product's bundler compiles it (`transpilePackages`). There is no dual build and no source maps to chase. The cost: tools that never compile `node_modules`, such as plain Node and Playwright, cannot import it.
- **Postgres over a queue.** The outbox shares the transaction with the change, and `FOR UPDATE SKIP LOCKED` gives queue semantics at this scale.
- **Stateless MCP.** Every request authenticates and builds its context from the token. There is no session store.
- **`can()` is the seam to a policy engine.** Today it reads the product's matrix. A product that needs fine-grained authorization (Permit.io, OPA) replaces it behind the same call.
