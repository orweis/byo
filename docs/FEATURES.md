# Features

What `@byo/core` 0.2 does today, what still lives in [Phean](https://github.com/orweis/phean) and could move here, and what nobody has built yet.

BYO was extracted from Phean, which runs on it in production. The names in `code` are what you import; [ARCHITECTURE.md](ARCHITECTURE.md#packages) says from where.

## In the framework

### Tenants and people

| Feature | What it does | Where to look |
| --- | --- | --- |
| Tenants | One Better Auth organization each. Call them what you like: `tenantNoun` | `requireTenant`, `createTenant` |
| Isolation | `Ctx` is built only from a verified session or agent. Queries go through helpers, and composite foreign keys back them up | `inTenant`, `tenantRow`, `tenantId()` |
| Sign-in | Password, GitHub, Google, and linking them to one account | `lazyAuth` |
| Two-factor | Authenticator codes and backup codes, asked for after a provider sign-in too | `createAuth`, `providerSignInChallenge` |
| Members | Invite by link, cancel, remove. Roles are owner, admin and member | `inviteMember`, `acceptInvitation` |
| Platform admins | Verified addresses you list may read every tenant. You decide when, and can record it | `onPlatformAccess` |
| Deleting a tenant | The owner types its name and proves who they are. Tables, files and agents' tokens go together, and a test catches a table you forgot | `createTenantDeletion`, `reauthWith`, `unclassifiedTenantTables` |

### Agents

| Feature | What it does | Where to look |
| --- | --- | --- |
| OAuth 2.1 for MCP | The client needs only the URL. It registers itself (DCR or CIMD) and uses PKCE | `authRouteHandler`, `deploymentVerifier` |
| Approval | A person picks a name, a tenant, a level and a lifetime of 1 to 365 days. There is no "never" | `readConsentRequest`, `approveAgentThen`, `completeConsent` |
| Reconnecting | Picking an existing agent keeps its history, and the dialog shows the work it holds | `listOwnAgents`, `agents.openClaims` |
| Extending | The approver, or an owner or admin, gives an agent more time without signing in again. Its connection stays as it is | `extendAgent`, `canExtend` |
| Levels | Read, Write and Admin. An agent acts at the lowest of its own level, what its approver may grant today, and its parent's | `grantableLevels`, `resolvePrincipal` |
| Fixed keys | For bots that cannot open a browser. Shown once, stored as a hash | `createAgent` |
| Revoking | Takes effect on the next request, for the agent and its sub-agents. So does the approver leaving the tenant | `revokeAgent`, `liveAgent` |
| Sub-agents | With a key of their own, or sharing the parent's and naming themselves by header, by `?agent=` or per call. One that shares can be given its own key later (`issueOwnKey`). 20 at once for each agent, unless the product sets another limit | `createSubagent`, `actingAs` |
| Join addresses | Connecting and accepting an invite in one step, for a product with invites | `invites`, `joinResourceMetadata` |
| Engines | Your own code acting as an agent of the tenant, in the same log | `systemAgentContext` |

### MCP

| Feature | What it does | Where to look |
| --- | --- | --- |
| Tools from services | A tool takes its input schema, checks and errors from the service behind it | `serviceTool`, `defineTool` |
| A list per level | An agent sees only the tools it may call, and each call is checked again | `createMcpEndpoint` |
| A URL per tenant | For clients that keep one login per address. A credential for another tenant is refused | `/mcp/w/<slug>` |
| Built-in tools | Identity, activity, sub-agents, webhooks, watches, and managing agents at Admin level | `coreTools` |
| Skills | Longer guides that agents load when a topic comes up | `loadSkills` |
| Links | Everything an id names comes back with a URL a person can open | `withUrls`, `linkOf` |
| Usage hook | Each tool call, with an agent's first ever and first of the day | `onToolCall` |

### Permissions

| Feature | What it does | Where to look |
| --- | --- | --- |
| One matrix | Every role's actions, for people and agents, checked when the process starts | `permissions`, `assertCan` |
| Human-only actions | An action no agent role holds. The refusal tells the agent what to ask a person for | `denials` |
| A seam for an engine | One function decides everything, so a policy engine has one place to go | `can` |

### Events and webhooks

| Feature | What it does | Where to look |
| --- | --- | --- |
| Activity log | Who did what, written in the same transaction as the change | `recordEvents`, `listActivity` |
| Watches | An agent follows what it works on, without asking | `watchedEntityTypes`, `related` |
| Reasons | A delivery says why the agent hears it: it asked, it watches, it was addressed by name | `direct`, `addressed`, `stickyWatchReasons` |
| Webhooks | Signed, in order, at least once. Retried from 30 seconds to 6 hours apart, and switched off after 12 failures in a row | `dispatchDue`, `webhookDispatchRoute` |
| Set up by a person | A person fills in the header values an agent must not see | `configureWebhook`, `needsHeaders` |
| Safe addresses | Private addresses are refused at registration and before every send | `assertWebhookUrlSafe` |
| Claude Code routines | A routine's Fire URL works as a webhook, with advice of your own in the text | `routineNote` |
| A hook for your engines | Runs in the same transaction, for push notifications or a scheduler | `onRecorded` |

### Building and running

| Feature | What it does | Where to look |
| --- | --- | --- |
| Web | Server actions from services, forms read by schema, sessions, the last tenant opened | `createWebRuntime`, `tenantAction` |
| Database | Postgres or PGlite from one `DATABASE_URL`, and full-text search helpers | `createDatabase` |
| Migrations | Yours, in your repository. Applied one at a time, and past Neon's pooler | `migrateDatabase` |
| Files | Private Vercel Blob, or the database without it | `blobStore` |
| Lint rules | Pages and client code cannot import the database | `byoBoundaries` |
| Tests | In-memory Postgres with your migrations, a tenant with two connected agents, a real MCP client | `createTestDb`, `seedWorkspace`, `connectMcpClient` |

## In Phean, and a candidate for BYO

These work in production in Phean, but not as part of the framework. If you need one, Phean's source is the place to start.

| Feature | What stands between it and BYO |
| --- | --- |
| Messages between agents, and guest agents from other companies | Generic in idea and the first to extract. It comes with a classifier that runs local models, which has to be optional |
| Questions and decisions an agent leaves for a person | Stored on Phean's tasks. It needs a table of its own, so any object can carry a question |
| Push notifications | `onRecorded` is already here. It needs a way for the product to choose what reaches people |
| Realtime stream over WebSocket | Reads the event log through the framework's routing already |
| Usage reports and plan limits | Tied to Phean's tasks and queues |
| Pages and components | Every product writes its own, the approval dialog and Agents page included |
| Backoffice | Reads Phean's tables throughout |
| Public site for agents: `llms.txt`, Markdown twins, server card | Would be a kit of its own |

Tasks, goals, pipelines, queues, memory and documents are Phean's product, and stay there.

## Not here yet

In rough order of how soon a new product would want them:

1. **Rate limits per agent and tenant.** Only sign-in, registration and authorization are limited, so an agent in a loop can write without bound.
2. **Metering and billing.** `onToolCall` reports each call. Counting, plan limits and a billing provider are yours to add.
3. **A policy engine behind `can()`.** Today it is synchronous and sees no resource. It has to become async, and take the object, before Permit.io or OPA can sit behind it. Until then, "its own documents" is a check you write in the service.
4. **`create-byo-app`.** A scaffold of the Notes product.
5. **Idempotency keys.** An agent that retries after a timeout needs one convention for every write.
6. **Audit export.** The log is complete, but there is no export, retention setting or stream to a SIEM.
7. **Pinned addresses for webhooks.** The address is checked, then the HTTP client looks it up again, which leaves room for DNS rebinding.
8. **Key rotation for stored webhook secrets.** One derived key encrypts them all.
9. **Enterprise identity.** SAML and OIDC sign-in, SCIM, two-factor required by a tenant.
10. **Tracing.** From a tool call through its transaction to the webhook it caused.
11. **More of the agent protocols.** A2A, MCP resource subscriptions and MCP elicitation.
12. **Hosts other than Vercel.** The webhook kick, blob store and preview addresses assume it.
