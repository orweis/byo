# BYO feature map

BYO ("bring your own agent") is the framework extracted from [Phean](https://github.com/orweis/phean), a hosted, multi-tenant task and goal ledger. Agents connect over remote MCP and do the work; people approve and decide.

The pattern: **the SaaS holds no model and no connectors.** The customer brings an agent (Claude Code, Cursor, a bot); it connects over MCP. The SaaS supplies the multi-tenant state, the human web interface, auth, policy and coordination.

This document maps Phean's capabilities to where each belongs: in the framework, or in the product.

## Update, December 2026

The tables below are the November map. They were made before Phean's December releases. Since then `@byo/core` 0.2 has taken in what those releases changed in the shared base (Phean `b4d8cb0` to `2d0e194`):

| Capability | In `@byo/core` |
| --- | --- |
| Reconnect an existing agent from the approval dialog, with the work it holds | `listOwnAgents`, `ReconnectAgentInput`, `agents.openClaims`, `assertCanTransferClaims` |
| Engines that work as an agent of the tenant | `systemAgentContext`, auth kind `system` |
| Events addressed to one agent, and parents hearing for their sub-agents | `events.addressed`, `forAgents`, `loadFollows` |
| Hooks for push notifications and engines | `events.onRecorded`, `quietActions` |
| Webhook setup by a person, with headers the agent never sees | `configureWebhook`, `testWebhook`, `needsHeaders` |
| Advice in the text sent to Claude Code routines | `events.routineNote` |
| Tenant deletion with proof of identity | `createTenantDeletion`, `reauthWith`, `clearPendingTenantBlobs`, `workspace_deletions` |
| Agent skills over MCP | `loadSkills`, `skills` on `createMcpEndpoint` |
| Usage and analytics hook | `onToolCall`, `agents.last_active_day` |
| Invite join addresses | `invites`, `joinResourceMetadata` |
| Security fixes: cron routes closed on previews, sessions ended by a password reset, hooks dropped with a rolled-back savepoint | `isAuthorizedCron`, `createAuth`, `inTransaction` |

Not taken in, because they are products' own or not yet separable from Phean's tasks. Each is a candidate for a module of its own:

| Phean feature | Why it stays for now |
| --- | --- |
| Agent messaging, guest agents, the message classifier | About 1,700 lines plus two local models. Generic in idea, so it is the first module to extract |
| Usage tracking (`report_usage`, plan limits) | Tied to Phean's tasks and queues |
| Pipelines and Smart Queues | Built on Phean's tasks |
| Push notifications, realtime stream | Generic. They need `onRecorded` and `loadFollows`, which are now in core |
| Backoffice | Reads Phean's tables throughout. The framework has the seam, `onPlatformAccess` |
| Agent-first public site (Markdown twins, server card, skills index) | Belongs in a site kit |
| Comms inbox, digest, onboarding, native sign-in | Product features. Native sign-in fits through `AuthOptions.plugins` |

## How to read this

Paths are relative to Phean's root.

**Class**

| Class | Meaning |
| --- | --- |
| **Core** | Goes into `@byo/core` as it is |
| **Core + ext** | Generic in the framework; the product supplies config or hooks. The extension point is named and listed in [Extension points](#extension-points) |
| **Product** | Stays in the app |

**Priority**

| Priority | Meaning |
| --- | --- |
| P0 | Every product needs it |
| P1 | Generic, and one product uses it today; extract in the second pass |
| P2 | Useful to the framework, not needed to build a product |

## 1. Tenancy and workspaces

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Tenant = Better Auth organization | One organization row per tenant; every domain table cascades from it | `src/server/auth/auth.ts` (organization plugin), `src/server/db/schema/auth.ts` | Core + ext: `tenantNoun` | P0 |
| `Ctx` | `{ db, tenant, actor }`, built only from a verified session or agent row. No service takes a tenant id from input | `src/server/domain/context.ts` | Core + ext: `systemActor` | P0 |
| Tenant-scoped query helpers | `inTenant(ctx, table)`, `tenantRow(ctx, table, id)`, `createdByFields(actor)` | `src/server/domain/context.ts` | Core | P0 |
| Structural isolation | `tenant_id` on every domain table plus composite foreign keys such as `(tenant_id, goal_id)` | `src/server/db/schema/domain.ts` | Core (a `tenantTable()` column helper) + Product (the tables) | P0 |
| Create a tenant | Slug validation, creator becomes owner | `src/server/auth/workspaces.ts`, `src/app/workspaces/` | Core + ext: `tenantNoun`, `slugPattern` | P0 |
| Slug rule | One regex for the schema, the form `pattern` and the MCP resource URL | `WORKSPACE_SLUG_PATTERN` in `src/lib/domain.ts`, used by `src/server/config.ts` | Core | P0 |
| Membership resolution | Session + URL slug to `Ctx`; a non-member gets the same 404 as a missing tenant | `requireWorkspace`, `visibleWorkspaces`, `getViewer` in `src/server/auth/session.ts` | Core | P0 |
| Members and invitations | Invite by link (the invitation id is the capability; accepting requires the invited email), cancel, remove | `src/server/auth/workspaces.ts`, `src/server/domain/tenants.ts`, `src/app/(auth)/invite/[id]/page.tsx`, `src/app/w/[slug]/members/page.tsx` | Core | P0 |
| Tenant overview across tenants | Headline numbers for every tenant a viewer sees | `getWorkspaceOverviews` in `src/server/domain/tenants.ts`, fed by `getWorkspaceStats` in `domain/overview.ts` | Core + ext: `tenantStats(db, tenantIds)` | P1 |
| Per-tenant settings row | One JSONB row per tenant, made on first save | `workspace_settings` (`workflow`), `src/server/domain/workflow.ts` | Core + ext: a typed `tenantSettings<T>` with optional compare-and-swap version | P1 |
| One tenant per agent connection | Each approval reaches one tenant; a second tenant is a second connection | `approveAgent` in `src/server/domain/agents.ts` | Core | P0 |

---

## 2. Human auth

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Email and password | Better Auth, cookie sessions, auto sign-in | `createAuth` in `src/server/auth/auth.ts`, `src/components/auth-form.tsx`, `src/app/(auth)/` | Core + ext: `limits.password` | P0 |
| GitHub and Google sign-in | On when the client id and secret are set | `oauthProviders()` in `src/server/config.ts`, `src/components/provider-mark.tsx` | Core + ext: `socialProviders` (a list, not two hard-coded names) | P0 |
| Account linking | Connect a provider to an existing account from `/account`, different emails allowed if verified | `account.accountLinking` in `auth.ts`, `src/app/account/`, `src/components/account/sign-in-methods.tsx` | Core | P1 |
| Two-factor (TOTP + backup codes) | Better Auth `twoFactor` plugin, plus `providerSignInChallenge` so a provider sign-in gets the same challenge | `src/server/auth/two-factor.ts`, `src/lib/two-factor.ts`, `src/app/(auth)/sign-in/two-factor/`, `src/components/account/two-factor-settings.tsx`, `qr-code.tsx`, migration `drizzle/0017_two_factor.sql` | Core (opt-in flag) | P1 |
| Roles | `owner`, `admin`, `member`; `platform_admin` is derived, not stored | `MEMBER_ROLES`, `INVITABLE_ROLES` in `src/lib/domain.ts`; `toMemberRole` | Core | P0 |
| Rate limits | Better Auth counters in Postgres (`rateLimit: { storage: "database" }`); sign-up, register and authorize limits | `auth.ts`, `oauthRegisterLimit`, `oauthAuthorizeLimit` in `config.ts` | Core + ext: `envPrefix` | P0 |
| Auth error wording | Error codes to sentences | `src/lib/auth-errors.ts` | Core | P1 |
| Optimistic sign-in redirect | Next 16 `proxy.ts` redirects signed-out visitors on protected prefixes | `src/proxy.ts` | Core + ext: `protectedPrefixes` | P0 |
| Lazy auth instance | `auth` is a Proxy so `next build` never opens the database; tests build a real one with `createAuth(db, baseUrl)` | `src/server/auth/auth.ts`, `auth.config.ts` | Core | P0 |

---

## 3. Agent identity and auth

This is the heart of the framework.

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| `agents` table | One row per agent identity whatever its credential: `auth_kind`, `access_level`, `access_expires_at`, `created_by_user_id`, `oauth_client_id`, `token_hash`, `last_seen_at`, `revoked_at`, `archived_at`, `parent_agent_id`, `shares_parent_key` | `src/server/db/schema/domain.ts` | Core | P0 |
| OAuth 2.1 authorization server for MCP | `@better-auth/mcp`, `@better-auth/oauth-provider`, `@better-auth/cimd`, the `jwt` plugin; PKCE S256; one-hour access tokens and refresh tokens | `createAuth` in `src/server/auth/auth.ts` | Core + ext: `appName`, `scopePrefix` | P0 |
| Discovery | RFC 9728 protected-resource metadata and RFC 8414 authorization-server metadata | `src/app/.well-known/**`, `authServerMetadataRoute`, `workspaceResourceMetadata` in `auth.ts` | Core | P0 |
| Client registration | CIMD (a URL client id) or open dynamic registration, public clients only, rate limited; unused clients pruned after 24 h | `auth.ts`, `src/server/auth/clients.ts` (`pruneUnusedClients`) | Core | P0 |
| Token verification | Signature, issuer, audience (the URL the request reached), type and expiry checked locally; the only claim read is `agent_id` | `src/server/auth/oauth.ts` (`createOAuthVerifier`, `verifyOAuthToken`) | Core | P0 |
| Approval dialog | The person names the agent and picks one tenant, a level they may grant and a lifetime. Approving the same name renews the same row | `src/app/oauth/approve/`, `src/components/approve-agent-form.tsx`, `src/server/auth/consent.ts`, `src/lib/oauth-consent.ts`, `approveAgent`, `approveAgentThen`, `findRenewableAgent`, `completeConsent` | Core + ext: `scopePrefix`, `tenantNoun`, dialog copy | P0 |
| Access levels | `read`, `write`, `admin` mapped to roles `agent_read`, `agent_write`, `agent_admin`; `grantableLevels(role)` reads the matrix | `AGENT_ACCESS_LEVELS`, `grantableLevels`, `lowerLevel` in `src/lib/domain.ts`; `agentRole` in `context.ts` | Core | P0 |
| Effective level | The lowest of the stored level, what the approver can grant now, and the parent's effective level | `resolvePrincipal` in `src/server/domain/agents.ts` | Core | P0 |
| Lifetimes | 1, 7, 30, 90 or 365 days, default 30, no "never" for OAuth agents | `AGENT_LIFETIME_DAYS`, `DEFAULT_AGENT_LIFETIME_DAYS`, `agentAccessEnds` | Core + ext: `agentLifetimes` | P0 |
| Fixed keys | 256 random bits, shown once, stored as SHA-256, Write level, no end date, owners and admins only | `generateAgentToken`, `createAgent`, `authenticateAgentToken` in `agents.ts`; `AGENT_TOKEN_PREFIX` | Core + ext: `tokenPrefix` | P0 |
| Liveness on every request | Not revoked, not expired, the approver still a member, and the parent all of those too | `liveAgent()` in `src/server/domain/agent-liveness.ts` | Core | P0 |
| One resolver | Every credential path ends in `resolvePrincipal`; `agentContext` builds the `Ctx` | `src/server/domain/agents.ts` | Core | P0 |
| Revocation | Takes effect on the next request; cascades to sub-agents, disables their webhooks, deletes refresh tokens (`revokeTokensOf`). `canRevoke` lets a person revoke what they approved | `revokeAgent`, `canRevoke` in `agents.ts` | Core | P0 |
| Archiving revoked agents | Files revoked agents off the Agents list | `archiveAgent`, `unarchiveAgent`, `archiveRevokedAgents` | Core | P1 |
| Refresh hardening | Refresh re-checks the agent; a replayed refresh token gets the same answer for 30 s; DPoP proofs refused | `REFRESH_REUSE_SECONDS`, `customAccessTokenClaims` in `auth.ts` | Core | P0 |
| Last seen | Written at most once a minute | `agents.ts` | Core | P0 |
| Agents page | Connection kind, level, end date, webhook health, revoke, the "Key for a bot" panel, copy-paste client snippets | `src/app/w/[slug]/agents/page.tsx`, `src/components/agent-list.tsx`, `connect-agent-form.tsx`, `connect-agent-section.tsx`, `src/lib/mcp-config.ts` | Core + ext: `clientSnippets`, `appName` | P0 |

---

## 4. Agent mapping

How an agent identity relates to other agents, to a tenant, and to the person answerable for it.

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Agent to tenant | The agent's row decides the tenant, never a token claim, tool input or URL | `resolvePrincipal`, `agentContext` in `agents.ts` | Core | P0 |
| Agent to approver | `created_by_user_id` records who approved or issued it; if that person leaves, the agent stops; if they are demoted, its level drops at once | `liveAgent()`, `resolvePrincipal` | Core | P0 |
| One live agent per approver and name | Approving the same name again renews the row, so history and watches stay | `findRenewableAgent`, `findLastApprovedAgent` | Core | P0 |
| Sub-agents with their own token | `parent_agent_id`, one level deep, at most 20 active, capped at the lower of the parent's level and Write | `createSubagent`, `MAX_SUBAGENTS` in `agents.ts`; tools `create_subagent`, `revoke_subagent` | Core + ext: `limits.subagents` | P0 |
| Named sub-agents by header | A sub-agent shares its parent's token and names itself; the row is found or made on first sight (`shares_parent_key`, a `shared:` placeholder hash) | `AGENT_NAME_HEADER`, `subagentName`, `resolveNamedSubagent` in `agents.ts` | Core + ext: `headerPrefix` | P0 |
| `?agent=` on a fixed key's URL | The same naming for clients that cannot set headers. Refused on an OAuth resource URL, where a query makes a different resource | `src/server/mcp/handler.ts` | Core | P0 |
| Per-call `actingAs` | Added to every tool's input schema; a hub relaying for several bots names one per call, and the tool is checked against that sub-agent's own level | `ACTING_AS` in `src/server/mcp/handler.ts` | Core | P0 |
| One sub-agent per name | `resolveNamedSubagent` reuses the parent's existing sub-agent of that name (oldest live first); `assertSubagentNameFree` refuses a second live one | `agents.ts` | Core: take Phean's version | P0 |
| "via" attribution | A sub-agent's request records its parent as `viaAgentName` ("Grok research (via Grok Bot)") | `src/lib/agent-sessions.ts`, `tasks.ts` | Core + ext: carried on `Actor` so any product can show it | P1 |
| Member list for agents | Names and roles only, no emails or ids | `listMemberNames` in `agents.ts`; tool `list_members` (admin only) | Core | P1 |
| Agent sessions | Where a person resumes with the agent: a URL, a session id or a resume command, per agent per task | `src/lib/agent-sessions.ts` (`AgentSession`, `withSession`, `RESUME_URL_SCHEMES`), `linkSession` in `tasks.ts` | Core + ext: `sessionAttachable` entity kinds (see section 6) | P1 |

---

## 5. MCP surface

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| `service(schema, run)` | A domain operation that validates its own input and exposes its schema, so MCP tools and web forms share it | `src/server/domain/service.ts` | Core | P0 |
| Declarative tools | `defineTool` and `serviceTool({ name, title, description, service, key, readOnly, destructive, adminOnly })`; annotations derived; `toolResult`, `toolError` | `src/server/mcp/tool.ts` | Core + ext: `writeAction` (see next row) | P0 |
| Tool gating by level | `toolAllowed`: admin tools need `agent:manage`; any other non-read-only tool needs one "write" action | `toolAllowed` in `tool.ts` hard-codes `task:write` | Core + ext: `writeAction`, or better a per-tool `requires: Action` | P0 |
| Per-level servers | One MCP server per access level, built on first use, so `tools/list` shows only what the level may call; checked again at call time | `createPheanMcpHandler`, `registerPheanServer` in `src/server/mcp/handler.ts` | Core + ext: `serverInfo.name` | P0 |
| Stateless Streamable HTTP | `mcp-handler`, no session store; `maxDuration = 300` for blocking tools | `src/app/mcp/route.ts` | Core | P0 |
| Per-tenant MCP URLs | `/mcp/w/[slug]` for clients that keep one login per URL. The slug never chooses the tenant: a credential whose agent works elsewhere is refused, tokens carry the URL as audience, and `customAccessTokenClaims` backstops it | `src/app/mcp/w/[slug]/route.ts`, `mcpResourceUrl`, `mcpResourceTarget` in `config.ts`, `ensureResource` in `auth.ts` | Core | P0 |
| Server instructions | The operating guide sent at initialization | `SERVER_INSTRUCTIONS` in `src/server/mcp/guidance.ts` | Core + ext: `instructions` | P0 |
| Prompts | Named prompts registered from a list | `PROMPTS` in `guidance.ts` (`sync_up`, `scan_sources`, `triage_inbox`, `daily_review`) | Core + ext: `prompts` | P0 |
| Identity tool | "Call this first": who you are, your level, when access ends, the tenant, the dashboard link | `whoami` in `src/server/mcp/tools.ts` | Core + ext: `whoamiExtras(ctx)` | P0 |
| Links in every result | `withUrls` walks each tool result and adds an absolute `url` to anything with a linkable id, on the origin the agent connected to | `src/server/mcp/links.ts`, `src/lib/links.ts` (`pathOf`, id prefixes) | Core + ext: `linkables` (id prefix to route) | P1 |
| Permalink route | `/w/[slug]/link/[id]` redirects any id to its page | `src/app/w/[slug]/link/[id]/route.ts` | Core + ext: `linkables` | P1 |
| Prefixed ids | `newId(prefix)` | `src/server/db/ids.ts` | Core + ext: `idPrefixes` | P0 |
| Tool context | `ToolContext` adds `url(path)` and `accessEndsAt` to `Ctx` | `tool.ts` | Core | P0 |
| Admin tools | `list_agents`, `revoke_agent`, `list_members` for Admin agents | `src/server/mcp/tools.ts` | Core | P0 |
| The tool list | 47 tools | `src/server/mcp/tools.ts` | Product (a list handed to the handler); Core ships the agent, webhook and activity tools | P0 |
| Mermaid views | `visualize` renders goal trees, kanban and timelines as Mermaid | `src/server/mcp/views.ts` | Product | - |

---

## 6. Agent to human interactions

"The agent proposes, the human disposes" is enforced in the policy matrix, which is the part to extract first.

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Human-only actions | An action no agent role holds, so the rule is server-side and not just in the prompt. Denial messages tell the agent what to ask a person for | `goal:decide` in `src/lib/permissions.ts`; `DENIAL_MESSAGES` in `src/server/domain/policy.ts` | Core + ext: `permissions`, `denialMessages` | P0 |
| Propose then approve | Agent-created goals start `proposed`; only a person changes a goal's status | `src/server/domain/goals.ts` | Core + ext: a small `approval` state helper (`proposed -> approved/declined`, who decided, when) over any product table | P1 |
| Questions and decisions | `InputRequest`: kind `question` or `decision`, the question, context, up to 8 options, `multiple`, links, the session to resume | `src/lib/agent-sessions.ts`, `requestInput`, `answerInput`, `resolveInput` in `src/server/domain/tasks.ts`; tool `request_input` | Core + ext: today it is JSONB on `tasks`; extract as an `input_requests` table keyed by `(entityType, entityId)` | P1 |
| Exactly-once answers | `collectAnswers` finds uncollected answers, marks them collected on locked rows and returns them; only `answered` and `answered_elsewhere` are delivered (`DELIVERED_OUTCOMES`) | `tasks.ts` | Core (moves with the row above) | P1 |
| Blocking wait | `waitForAnswers` polls `collectAnswers` every 1.5 s, default 55 s, at most 240 s. A blocking tool call is the one wake-up every MCP client supports | `tasks.ts`; tool `wait_for_answers` | Core | P1 |
| Take an answer back | The person has Undo until the agent collects (`task.input_retracted`) | `tasks.ts` | Core | P1 |
| Decisions page | Open requests first, answered history, keyboard selection, a favicon count | `src/app/w/[slug]/decisions/page.tsx`, `src/components/open-questions.tsx`, `answered-decisions.tsx`, `decision-keys.tsx`, `multiple-choice.tsx`, `favicon-badge.tsx` | Core + ext (a page a product mounts) | P1 |
| Resume a session | One click from the web app back into the agent's conversation; safe schemes only (`RESUME_URL_SCHEMES`, `isResumeUrl`, `webUrl`), rendered through `OutsideLink` | `src/lib/agent-sessions.ts`, `src/components/agent-sessions.tsx` (`ResumeLink`, `ResumePopover`) | Core + ext: `resumeSchemes` | P1 |
| Links agents leave | `LinkInput`, `normalizeLinks`, kinds `conversation`, `source`, `doc`, `other`, at most 10 | `src/lib/agent-sessions.ts`, `src/server/domain/schemas.ts` | Core | P1 |
| Handoffs to people | One operator per task (an agent's claim or a person who took it); `delegation` states `handing_off`, `picking_up`, `returned` | `handOffTask`, `takeTask`, `cancelHandOff` in `tasks.ts`; `DELEGATION_STATES`; `src/components/hand-off-form.tsx`, `handoffs.tsx` | Core + ext: generic over an "operable" entity; today welded to `tasks` | P2 |

---

## 7. Agent to agent interaction

Coordination rests on database guarantees, never on agents behaving.

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Activity cursor | `get_activity` reads the shared event log from an inclusive `since`, so each agent catches up on the others | `listActivity` in `src/server/domain/events.ts` | Core + ext: `activityFilters` | P0 |
| Never hear yourself | An agent's own actions are never routed back to it | `reasonsFor` in `src/server/webhooks/routing.ts` | Core | P0 |
| Atomic claim | `claim_task` is a conditional update; the loser gets a `conflict` naming the holder; `assertNotClaimedByOther` guards later writes | `claimTask`, `releaseTask` in `src/server/domain/tasks.ts` | Core + ext: a `claim(table, id)` helper over any product table | P1 |
| Capture de-duplication | Unique `(tenant_id, source, source_ref)`; a bulk capture reports what it skipped | `captureTasks` in `tasks.ts`; schema in `domain.ts` | Core: an idempotency convention and helper; Product: the keys | P1 |
| Optimistic versions | `expectedVersion` on an update; the loser gets a `conflict` | `updateDocument` in `src/server/domain/documents.ts` | Core: a `casUpdate` helper | P1 |
| Handoffs between agents | `hand_off_task` names a live agent of the tenant; the target hears `handed_to_you` whatever its topics, and the giver keeps a `handoff` watch (`handed_off_by_you`) | `handOffTask` in `tasks.ts`; `HANDOFF_ACTION`, `reasonsFor` in `routing.ts`; `drizzle/0016_handoff_watches.sql` | Core + ext (moves with handoffs, section 6) | P2 |
| Watches | `(agent, entity)` rows; acting on an object follows it automatically; `watch`, `unwatch`, `list_watches` | `trackActorWatches`, `concerns` in `routing.ts`; `watch`, `unwatch`, `listWatches` in `src/server/domain/webhooks.ts`; `WATCHED_ENTITY_TYPES`, `WATCH_REASONS` | Core + ext: optional module; `watchKinds`, `concerns(event)` | P1 |
| Next-action suggestions | Handoffs to the agent first; skips work other operators hold or that waits on a person | `suggestNextActions` in `tasks.ts` | Product | - |
| Shared memory | What one agent learned, another can recall | `src/server/domain/memory.ts` | See section 9 | P1 |

---

## 8. Events and notifications

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Activity log | Append-only `events`: actor, action, entity, summary, JSONB `data`; indexed on `(tenant_id, created_at desc)` | `events` in `src/server/db/schema/domain.ts`; `src/lib/activity.ts` | Core + ext: `eventActions`, `entityTypes` | P0 |
| `recordEvents` | The one way to log a change. In the caller's transaction it records watches and queues deliveries; after commit it wakes the dispatcher | `src/server/domain/events.ts` | Core (watches as an optional step) | P0 |
| Transactions and commit hooks | `inTransaction` (nested calls become savepoints) and `onCommit` | `src/server/domain/context.ts` | Core | P0 |
| Topics | Each event maps to topics; a webhook hears only the topics it chose | `topicsOf` in `routing.ts`; `WEBHOOK_TOPICS = decisions, tasks, goals, memory` | Core + ext: `topics`, `topicsOf(action)` | P0 |
| Routing reasons | Why an agent hears an event: `asked_by_you`, `handed_to_you`, `watching:<kind>`, `in_watched_goal`, `workspace` (scope `all`) | `reasonsFor`, `enqueueDeliveries` in `routing.ts` | Core + ext: `reasonsFor` built from pluggable rules | P0 |
| Transactional outbox | One `webhook_deliveries` row per (webhook, event), written with the change | `enqueueDeliveries` in `routing.ts`; `webhooks`, `webhook_deliveries` tables | Core | P0 |
| Dispatcher | Leases a webhook (not a delivery) with `FOR UPDATE SKIP LOCKED`; batches of 25 in order; 10 s timeout; backoff 30 s to 6 h; disabled after 12 failures; 7-day pruning | `src/server/webhooks/dispatch.ts` (`dispatchDue`, `postSigned`, `backoffSeconds`, `pruneDeliveries`) | Core + ext: `eventUrl`, `payloadEnvelope` | P0 |
| After-commit kick | `scheduleDispatch` runs the dispatcher under `waitUntil`; overlapping kicks fold into one pass | `src/server/webhooks/trigger.ts` | Core | P0 |
| Cron sweep | Every minute: retries, missed kicks, pruning; authorized by `CRON_SECRET` | `src/app/api/webhooks/dispatch/route.ts`, `vercel.json` | Core | P0 |
| Signing | `<Product>-Signature: t=,v1=HMAC-SHA256(secret, "t.body")`, 5-minute tolerance; `whsec_` secrets stored with AES-256-GCM under a key from `<PREFIX>_WEBHOOK_KEY` or HKDF of `BETTER_AUTH_SECRET` | `src/server/webhooks/signing.ts` | Core + ext: `headerPrefix`, `envPrefix`, `secretKdf` | P0 |
| Payload | The event, not the object: `{ type: "<product>.events", deliveryId, webhookId, <tenantNoun>: {slug,name}, agent, events[] }` with a link per event | `dispatch.ts` | Core + ext: `eventTypePrefix`, `tenantNoun`, `eventUrl` | P0 |
| Endpoint's own headers | Up to 10 custom headers, stored encrypted, names kept for display, reserved names refused | `registerWebhook` in `src/server/domain/webhooks.ts` | Core | P0 |
| Webhook tools | `register_webhook` (one per agent, secret shown once), `get_webhook`, `ping_webhook`, `delete_webhook` | `src/server/domain/webhooks.ts`, `tools.ts` | Core | P0 |
| SSRF guard | https only, no credentials, no `localhost`/`.internal`/`.local`; every resolved address public; checked at registration and before each send; redirects never followed | `src/server/webhooks/url-safety.ts` (`assertWebhookUrlSafe`, `isPrivateAddress`) | Core: rename to a general `assertOutboundUrlSafe` | P0 |
| Claude Code routines | A routine's Fire URL gets the `{ text }` body and beta headers it expects | `src/server/webhooks/routines.ts` | Core + ext: `webhookAdapters` (a URL matcher plus a body transform) | P2 |
| Realtime stream | `/api/events` WebSocket for agents with no public endpoint. Reads the event log from a cursor every 2 s, looks back a minute for late-committing ids, leases in `realtime_streams`, ends at token expiry with `reconnect` | `src/server/realtime/stream.ts`, `realtime/auth.ts`, `src/app/api/events/route.ts`; subprotocols `phean.v1`, `phean.bearer.<token>` | Core + ext: `streamProtocol`; needs `@vercel/functions` `upgradeWebSocket` | P1 |
| Digest emails | One mail a day per subscriber at their hour and time zone, through Resend when configured; the same digest as a page | `src/server/domain/digest.ts`, `src/server/digest/{email,render,send}.ts`, `src/app/api/digest/route.ts`, `src/app/w/[slug]/digest/page.tsx`, `drizzle/0014_digest_subscriptions.sql` | Core + ext: `sendEmail` transport, subscriptions and the hourly cron are Core; `buildDigest(ctx)` and the template are Product | P2 |
| Auto-refresh for people | Pages refresh every 15 s while the tab is visible | `src/components/auto-refresh.tsx` | Core | P0 |
| Activity feed | The log rendered for people | `src/components/activity-feed.tsx`, `src/lib/activity.ts` | Core + ext: `eventActions` labels | P1 |

---

## 9. Storage

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Postgres or PGlite by URL | `postgres://`, `pglite:./path` or `pglite:memory`, same schema and SQL; `pg` pool registered with `attachDatabasePool` | `src/server/db/client.ts`, `db/url.ts`, `db/pglite.ts` | Core | P0 |
| Lazy handle | `getDb()` inside functions, `lazyDb` at module load; nothing opens the database at import | `db/client.ts` | Core | P0 |
| Column helpers | `publicColumns(table, omit)`, `patchOf(fields)` (`undefined` leaves, `null` clears), `timestampTz` | `src/server/db/columns.ts`, `db/raw.ts` | Core | P0 |
| Auth schema | Generated by `pnpm auth:schema` from the Better Auth config | `src/server/db/schema/auth.ts` | Core | P0 |
| Core schema | `agents`, `events`, `webhooks`, `webhook_deliveries` (plus optional `watches`, `realtime_streams`, `digest_subscriptions`, `document_blobs`) | Mixed into `src/server/db/schema/domain.ts` | Core, in a schema file of its own | P0 |
| Product schema | Goals, tasks, memories, documents, workspace settings | `schema/domain.ts` | Product | - |
| Blob store | One interface, two drivers: private Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set, a `bytea` table otherwise. Keys `tenants/<id>/...`; only services reach it | `src/server/storage/blobs.ts` (`blobStore(ctx)`, `documentKey`), `blobStoreConfig()` in `config.ts` | Core + ext: `blobDrivers` | P1 |
| Documents | Files on tasks and goals, 12 formats, versioned with `expectedVersion`, served only by an access-checked route with `nosniff` and a sandbox CSP | `src/server/domain/documents.ts`, `src/lib/documents.ts`, `src/app/w/[slug]/documents/`, `src/components/documents/` | Core + ext: `documentParents` (which entity kinds a document hangs off) | P1 |
| Markdown and Mermaid rendering | `MarkdownView` (no raw HTML, unsafe schemes dropped), Mermaid strict mode loaded on demand | `src/components/documents/markdown-view.tsx`, `mermaid-diagram.tsx` | Core (`@byo/ui`) | P1 |
| Memory | Long-term notes with a kind, tags and an optional goal or task link; agents forget only their own | `src/server/domain/memory.ts`, `src/app/w/[slug]/memory/page.tsx` | Core + ext: ship both shapes (searchable notes; versioned key/value) with `memoryKinds` | P1 |
| Full-text search | Generated `tsvector` columns, GIN indexes; `prefixTsQuery` strips operators so no input can raise a syntax error | `src/server/db/fts.ts`, `src/server/domain/search.ts`, `src/lib/suggestions.ts`, `src/lib/highlight.ts` | Core (`fts.ts` helpers) + ext: `searchables` (table, columns, weights) | P1 |
| Domain errors | `invalid`, `not_found`, `forbidden`, `conflict`; anything else is `internal_error` | `src/server/domain/errors.ts` | Core | P0 |
| Vocabulary tables | `as const` lists behind the Postgres enum, the zod schema and the UI's `{ label, tone }` | `src/lib/domain.ts` | Core (the core half: roles, levels, lifetimes, webhook states, `LIMITS`) + Product | P0 |

---

## 10. Policy and authorization

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Permission matrix as data | `ACTIONS`, `PERMISSIONS: Record<PolicyRole, Action[]>`, `roleCan`. Client-safe, so the dialog reads the same table as the server | `src/lib/permissions.ts` | Core + ext: `permissions` | P0 |
| Core actions | `agent:manage`, `agent:connect`, `agent:issue_key`, `agent:delegate`, `webhook:manage`, `member:manage`, and a tenant read action | `src/lib/permissions.ts` | Core: fix as `tenant:read` and reserve the `agent:`, `webhook:`, `member:` namespaces | P0 |
| `can` and `assertCan` | One function; services call it, adapters never do | `src/server/domain/policy.ts` | Core + ext: `denialMessages` | P0 |
| Permit.io seam | `can()` is the single place a fine-grained policy engine would plug in (ARCHITECTURE.md, design decision 4). It is synchronous today and takes no resource | `src/server/domain/policy.ts` | Core + ext: `policyEngine` (must become `async` and take an optional resource to be a real seam) | P1 |
| Level-aware grants | Members grant up to Write; Admin needs `agent:manage` | `grantableLevels` in `src/lib/domain.ts` | Core | P0 |
| Ownership rules beside the matrix | A person revokes what they approved; an agent changes only its own documents and memories; an agent cannot change work another operator holds | `canRevoke` in `agents.ts`; `documents.ts`; `memory.ts`; `assertNotClaimedByOther` in `tasks.ts` | Core (`canRevoke`) + Product. These are the first candidates for relationship-based rules behind the Permit.io seam | P1 |
| Policy tests | The full role-by-action matrix | `tests/policy.test.ts` | Core: a matrix test generated from the product's `permissions` | P0 |

---

## 11. Web human interface

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| `tenantAction` | A server action in one line: resolves the session from the posted slug, reads the fields the service's schema names, runs it, revalidates the tenant's pages, returns form state | `src/server/actions.ts` (`tenantAction`, `attempt`, `expectedErrorMessage`) | Core + ext: `routes.tenantRoot` | P0 |
| `formToInput` | `FormData` to schema-shaped input | `src/server/forms.ts` | Core | P0 |
| `ActionForm`, `ActionButton` | `useActionState` forms that work without client JavaScript; `notice`, `undo`, `confirm`, `exits` | `src/components/ui/action-form.tsx`, `action-button.tsx`, `src/lib/action-state.ts` | Core (`@byo/ui`) | P0 |
| Status region and undo | One live region per tenant layout; undo for frequent actions, confirm for rare ones | `src/components/ui/status-region.tsx` | Core | P0 |
| Design-system primitives | `Button`, `Card`, `Badge`, `Field`, `Popover`, `Avatar`, `Stat`, `CopyButton`, `CountedTextarea`, `DateInput`, `InfoTip`, `ScrollX`, `SubmitButton`, `ToolbarSelect`, `segmented`, `table` | `src/components/ui/` | Core (`@byo/ui`) | P0 |
| Phean-only primitives | `ChipRail`, `CopyLinkButton`, `ExpandableRow`, `FocusOnLoad`, `Peek` | `src/components/ui/` | Core (`@byo/ui`) | P1 |
| Design tokens | Tailwind 4 with the default palette off; tokens in `globals.css` | `src/app/globals.css`, `DESIGN.md` | Core + ext: `tokens`; the two stylesheets must be reconciled first | P1 |
| Appearance | Light, Dark, System in a cookie, rendered as `<html data-appearance>` | `src/lib/appearance.ts`, `src/components/appearance-picker.tsx`, `getAppearance` in `src/server/web.ts` | Core + ext: `cookiePrefix` | P0 |
| Themes | Four named palettes, generated into `themes.css`, contrast-tested per pair | `src/lib/themes.ts`, `theme-tokens.ts`, `theme-css.ts`, `scripts/themes.ts`, `src/components/theme-picker.tsx`, `tests/themes.test.ts` | Core + ext: `themes` | P2 |
| App shell | Header, tenant nav with counts, skip link, error boundaries, 404 | `src/components/app-header.tsx`, `workspace-nav.tsx`, `page-header.tsx`, `skip-link.tsx`, `error-notice.tsx`, `src/app/error.tsx` | Core + ext: `tenantPages` (Phean's `WORKSPACE_PAGES` in `src/lib/workspace-pages.ts`) | P0 |
| Routes table | Every in-app path in one place | `src/lib/routes.ts` | Core (auth, tenant, agents, members, mcp) + Product | P0 |
| Page helpers | `orNotFound`, `absoluteUrl` | `src/server/web.ts` | Core | P0 |
| Peek (parallel route) | An item opens over the list and as a full page, from one view | `src/app/w/[slug]/@peek/`, `src/components/ui/peek.tsx` | Core + ext (a pattern and a primitive) | P2 |
| Keyboard shortcuts | A `?` legend; no key bound while a field has focus | `src/components/keyboard-shortcuts.tsx`, `search-shortcut.tsx` | Core + ext: `shortcuts` | P2 |
| Account page | Sign-in methods, two-factor, appearance | `src/app/account/` | Core | P1 |
| Board, timeline, charts, goal tree, calendar, map | The task product's own screens | `src/components/kanban-board.tsx`, `charts/`, `task-*.tsx`, `goal-*.tsx`, `src/lib/timeline.ts` and friends | Product | - |
| Landing page and marketing | | `src/app/page.tsx`, `src/components/marketing/` | Product | - |

---

## 12. Operations

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Migrations | drizzle-kit SQL in `drizzle/`, applied forward-only under an advisory lock (`MIGRATION_LOCK_KEY`), run in `vercel-build` before `next build` | `src/server/db/migrate.ts`, `scripts/migrate.ts`, `drizzle/` (18 migrations) | Core (the runner) + ext: `migrationFolders` (core and product) | P0 |
| Health | Liveness plus a database round trip | `src/app/api/health/route.ts` | Core | P0 |
| Cron | Routes authorized by `CRON_SECRET`, open only outside production without it | `src/app/api/webhooks/dispatch/route.ts`, `src/app/api/digest/route.ts`, `vercel.json` | Core: a `cronRoute(handler)` wrapper + ext: `crons` | P0 |
| Config readers | `appUrl` (explicit, Vercel production, Vercel preview, localhost), `trustedOrigins`, `platformAdminEmails`, `oauthProviders`, `blobStoreConfig`, `emailConfig` | `src/server/config.ts` | Core + ext: `envPrefix` | P0 |
| Deployment on Vercel | Fluid compute, Neon pooled connection, `waitUntil`, `attachDatabasePool`, Vercel Blob, Vercel Cron | `docs/DEPLOYMENT.md`, `vercel.json`, `next.config.ts` | Core (a deployment guide and a `vercel.json` template) | P0 |
| Self-hosting | Runs anywhere with Postgres; the docs say how | `content/docs/self-hosting.md` | Core (docs) | P2 |
| Platform admins | Verified emails in `<PREFIX>_PLATFORM_ADMINS` see every tenant read-only | `isPlatformAdmin`, `visibleWorkspaces` in `src/server/auth/session.ts`; `platform_admin` in `permissions.ts` | Core + ext: `envPrefix` | P0 |
| CI | `pnpm check` (typecheck, lint, unit) and `pnpm test:e2e` on every pull request | `.github/workflows/ci.yml`, `package.json` scripts | Core (a template) | P0 |

---

## 13. Developer experience

| Feature | What it does | Where (Phean) | Class | Pri |
| --- | --- | --- | --- | --- |
| Test database | A fresh in-memory PGlite per suite with the real migrations | `createTestDb` in `tests/support/db.ts` | Core (`@byo/testing`) | P0 |
| Fixtures | `seedUser`, `seedTenant`, `addMember`, `asUser`, `connectAgent`, `seedWorkspace` (an owner and two agents on real tokens) | `tests/support/db.ts` | Core + ext: `seedTenantExtras` | P0 |
| In-process MCP client | A real MCP SDK client over Streamable HTTP against the real route handler | `tests/support/mcp.ts` (`connectMcpClient`, `inProcessFetch`, `dataOf`) | Core | P0 |
| OAuth test server | Sign up, register, PKCE, authorize, redeem, refresh, approve, in process | `tests/support/oauth.ts` | Core | P0 |
| Shared test suites | Isolation, policy, tenants, agents, agent approval, OAuth, OAuth consent, webhooks | `tests/{isolation,policy,tenants,agents,agent-approval,oauth,oauth-consent,webhooks}.test.ts` | Core: ship as conformance suites a product runs against its own config | P1 |
| Seed and demo account | `pnpm db:seed`: a demo person, demo tenants, history | `scripts/seed.ts`, `scripts/demo-account.ts`, `scripts/sample-history.ts` | Core (demo account, tenants) + Product (content) | P0 |
| Scripted agent | A tiny MCP client for scripts and e2e | `scripts/mcp-agent.ts` (`connectAgent`) | Core | P0 |
| Demo agents | Scripted agents that play a believable day | `scripts/demo-agents.ts` | Product | - |
| Env loading | Loads `.env` files the way Next does | `scripts/env.ts` | Core | P0 |
| e2e helpers | `newWorkspace`, `signUp` (waits out the sign-up rate limit), `issueToken`, `asAgent`, `approveClient`, `openTab`, `card`, `popover`, `expectAccessible`, `expectNothingCutOff` | `e2e/support/{accounts,agents,navigation,locators,checks,env}.ts` | Core (`@byo/testing/e2e`) | P0 |
| Scripted OAuth client | A client that knows only the URL, for Playwright | `e2e/support/oauth-client.ts` | Core | P0 |
| TOTP helper | Codes for two-factor specs | `e2e/support/totp.ts` | Core | P1 |
| Skills for agents | Installable `SKILL.md` files; `tests/skills.test.ts` checks tool names, fields, limits and examples against the server and runs the webhook verifiers | `skills/phean-{decisions,documents,handoffs,webhooks}/SKILL.md` | Core + ext: the webhooks skill is a template over `headerPrefix`; the rest are Product. The skill-conformance test is Core | P1 |
| Docs site | Markdown in `content/docs` rendered at `/docs` | `src/app/docs/`, `src/server/docs.ts`, `src/lib/docs.ts`, `src/components/doc-article.tsx`, `docs-nav.tsx`; `tests/docs.test.ts` | Core + ext: `docsContent` | P2 |
| `llms.txt` | The docs for agents, short and full | `src/app/llms.txt/route.ts`, `src/app/llms-full.txt/route.ts` | Core | P2 |
| Client setup pages | One page per client (Claude Code, Cursor, VS Code, ChatGPT, Grok) and "your own bot" | `content/docs/*.md`, `src/lib/mcp-config.ts` | Core + ext: `clientSnippets` | P1 |
| AGENTS.md | The rules that are easy to break, for coding agents working on the repo | `AGENTS.md` | Core: a framework AGENTS.md the product extends | P1 |

---

## Extension points

Everything a product hands to `@byo/core`. The type sketches are indicative; the values are what each app has today.

| Name | Type sketch | Phean |
| --- | --- | --- |
| `appName` | `string` | `"Phean"` |
| `serverInfo.name` | `string` | `"phean"` |
| `tenantNoun` | `{ singular: string; plural: string }` (copy, payload key, list route) | `workspace` / `workspaces` |
| `envPrefix` | `string` | `PHEAN_` (`APP_URL`, `PLATFORM_ADMINS`, `WEBHOOK_KEY`, `WEBHOOK_ALLOW_PRIVATE`, `BLOB_DRIVER`, `EMAIL_FROM`, `OAUTH_REGISTER_LIMIT`, `OAUTH_AUTHORIZE_LIMIT`) |
| `tokenPrefix` | `string` | `phn_` |
| `headerPrefix` | `string` (yields `<P>-Agent-Name`, `<P>-Signature`, `<P>-Webhook-Id`, `<P>-Delivery-Id`, `User-Agent`) | `Phean` |
| `scopePrefix` | `string` (yields `<p>:read`, `<p>:write`, `<p>:admin`) | `phean:` |
| `eventTypePrefix` | `string` (yields `<p>.events`, `<p>.ping`) | `phean` |
| `cookiePrefix` | `string` | `phean-` (`appearance`, `theme`) |
| `streamProtocol` | `{ version: string; bearerPrefix: string }` | `phean.v1`, `phean.bearer.` |
| `secretKdf` | `{ salt: string; info: string; devKey: string }` | salt `sha256("phean")`, info `"phean webhook secrets v1"` |
| `idPrefixes` | `readonly string[]`; core reserves `ag`, `wh` | `g t m ag q wh d rs` |
| `permissions` | `{ actions: readonly string[]; matrix: Record<PolicyRole, readonly Action[]> }`; core adds `tenant:read`, `agent:*`, `webhook:manage`, `member:manage` | adds `goal:write`, `goal:decide`, `task:write`, `memory:write`, `document:write`, `workflow:manage`, `digest:subscribe` |
| `humanOnlyActions` | `readonly Action[]` (asserted: no agent role holds them) | `goal:decide`, `agent:issue_key`, `member:manage`, `workflow:manage` |
| `denialMessages` | `Partial<Record<Action, string>>` | 6 messages in `policy.ts` |
| `writeAction` | `Action`, or per tool `requires?: Action` | `task:write` |
| `policyEngine` | `(actor, action, resource?) => boolean \| Promise<boolean>` | the matrix |
| `systemActor` | `{ id: string; name: string } \| null` | none |
| `agentLifetimes` | `{ days: readonly number[]; default: number }` | `[1,7,30,90,365]`, 30 |
| `limits` | `Record<string, number>` merged over core `LIMITS` | `LIMITS` in `lib/domain.ts` (password, slug, names, sub-agents) |
| `socialProviders` | `readonly ("github" \| "google" \| ...)[]` | github, google |
| `tools` | `readonly Tool[]` | 47, of which about 12 are core (agents, webhooks, activity, whoami) |
| `instructions` | `string` | `SERVER_INSTRUCTIONS` |
| `prompts` | `readonly { name; title; description; text }[]` | `sync_up`, `scan_sources`, `triage_inbox`, `daily_review` |
| `guidanceTopics` | `Record<string, () => string>` | none |
| `whoamiExtras` | `(ctx) => Promise<object>` | workflow stages, dashboard link |
| `linkables` | `Record<IdPrefix, (slug, id) => path>` | `t g d m q` (`lib/links.ts`) |
| `eventActions` | `readonly string[]` plus `{ label }` per action; core has `agent.*`, `member.*`, `webhook.*` | adds `task.*` (16), `goal.*` (7), `memory.*`, `document.*`, `workspace.*` (`lib/activity.ts`) |
| `entityTypes` | `readonly string[]`; core has `agent`, `member`, tenant | `goal task memory document` |
| `topics` | `readonly string[]` and `topicsOf(action): Topic[]` | `decisions tasks goals memory` |
| `routingRules` | `((event, listener, watching) => string[])[]` | answers to the asker, handoffs to the target, watches, scope `all` |
| `watchKinds` | `{ kinds: readonly string[]; concerns(event): {type,id,reason}[]; tables: Record<kind, Table> } \| null` | `task goal memory` |
| `eventUrl` | `(base, slug, event) => string` | decisions, goal, memory or board |
| `webhookAdapters` | `{ match(url): boolean; body(json): string; headers }[]` | Claude Code routines |
| `tenantStats` | `(db, tenantIds) => Promise<Map<id, Stats>>` | `getWorkspaceStats` |
| `tenantPages` | `readonly { key; label; path; count? }[]` | `WORKSPACE_PAGES` |
| `protectedPrefixes` | `readonly string[]` | `/account /workspaces /w /invite /oauth` |
| `shareables` | `Record<kind, { table; canRead(access, row) }>` | none |
| `searchables` | `{ table; columns; weights }[]` | goals, tasks, memories, documents |
| `documentParents` | `readonly EntityType[]` | `task`, `goal` |
| `blobDrivers` | `"vercel-blob" \| "database"` | both |
| `crons` | `{ path; schedule; run(db) }[]`; core adds the webhook sweep | the digest, hourly |
| `exporters` | `((ctx) => Promise<object>)[]` | none |
| `clientSnippets` | `(tenant, url, token?) => Snippet[]` | `lib/mcp-config.ts`, server name `phean-<slug>` |
| `resumeSchemes` | `readonly string[]` | `https http cursor vscode vscode-insiders windsurf zed claude slack msteams` |
| `migrationFolders` | `{ core: string; product: string }` | one folder, 18 files |
| `themes` / `tokens` | `Record<ThemeId, { light; dark }>` | `dusk ledger ink console` |
| `sendEmail` | `(email) => Promise<void>` | Resend (`server/digest/email.ts`) |

---

## Gaps: what a BYO framework should still gain

Ordered by how soon a third product would hit them.

1. **Metering and billing of agent usage.** Nothing counts tool calls, tokens stored, blobs, webhook deliveries or seats. Needed: a per-tenant, per-agent usage ledger fed from the MCP handler and the dispatcher, plan limits, and a billing provider hook.
2. **Per-tenant and per-agent rate limits.** The only limits are Better Auth's on sign-in, registration and authorize. One agent in a loop can write without bound. Needed: a limiter in the MCP handler keyed by agent and tenant, with a clear `rate_limited` tool error that tells the agent when to retry.
3. **A real policy engine behind the seam.** `can(actor, action)` is synchronous and sees no resource, so "its own documents" and "work another operator holds" are hand-written checks beside the matrix. Making the seam `async` with an optional resource is a prerequisite for Permit.io or any ReBAC/ABAC engine, and for per-agent scopes narrower than a level (this goal only, read-only on that folder).
4. **Audit export.** The activity log is complete but only readable in the app and through `get_activity`. Needed: export by date range (JSONL, CSV), a retention policy, a tamper-evident chain, and a stream to a SIEM. Auth events (sign-ins, approvals, revocations, level changes) should land in the same log; today only some do.
5. **An agent-to-agent messaging channel.** *Phean has had one since December 2026; the framework does not yet.* In the framework, agents coordinate only through shared state: claims, handoff notes, memory, the activity log. There is no way for one agent to ask another a question and wait for the reply. `request_input`, pointed at an agent instead of a person, is most of the mechanism.
6. **A2A protocol support.** Agents are MCP clients only. An Agent Card per tenant and A2A task endpoints over the same identities would let agents that speak A2A take part without an MCP client, and would give handoffs a standard wire format.
7. **MCP resources and subscriptions.** Phean's IDEAS.md (idea 8) proposes exposing objects as MCP resources with `resources/subscribe`, reusing `reasonsFor` and the stream cursor. It would be a third delivery path beside webhooks and the WebSocket, and the only one that needs nothing from the client but MCP.
8. **MCP elicitation and MCP Apps.** A person sitting at the client could answer a decision inline instead of visiting the Decisions page.
9. **DNS-rebinding protection for outbound calls.** ARCHITECTURE.md names the gap: the address is checked, then the HTTP client resolves again. Pinning the resolved address belongs in the framework's one guarded `fetch`.
10. **Notifications to people beyond one digest.** No per-event email, no push, no Slack or Teams, no "answer from the notification" link (IDEAS.md idea 3), and no deadline on a decision (idea 2).
11. **Enterprise identity.** No SSO (SAML/OIDC), no SCIM, no domain-verified auto-join, no enforced two-factor per tenant, no session management page.
12. **Tenant lifecycle.** Deletion is in core since 0.2. No suspension flow, no ownership transfer, no data-retention setting, no export or import.
13. **Secrets handling.** One HKDF-derived key encrypts every webhook secret, with no rotation path and no per-tenant keys. A framework needs versioned keys and a re-encrypt job.
14. **Observability.** `console.error` and one health route. No structured logs, no traces across "tool call, transaction, outbox, delivery", no per-tenant metrics, no dead-letter view for operators.
15. **Agent quality signals.** IDEAS.md idea 6 (agent scorecards) is a framework feature: tasks done, questions asked, time to answer, releases, all from the event log.
16. **Approval rules.** IDEAS.md idea 7: a person pre-approves what matches a rule, recorded as approved by the rule. It generalises "human disposes" without weakening it.
17. **Idempotency keys on every write tool.** Phean relies on natural keys. An agent retrying after a timeout needs one convention everywhere.
18. **Per-tenant custom domains and branding** for public pages.
19. **A scaffolder.** `create-byo-app` producing a product's shell, so nobody has to fork Phean and strip its domain.

---

## Top risks of the extraction

1. **Product strings that are really persistent identifiers.** Changing any of these silently breaks live deployments: the HKDF salt and info in `webhooks/signing.ts` (stored webhook secrets become undecryptable), OAuth scope names (`phean:write` in issued consents and tokens), the token prefix (`authenticateAgentToken` rejects keys that do not start with it), the signature and agent-name headers (every bot's verifier and every hub), the payload `type` and the tenant's key (every receiver), `oauth_resource` names, cookie names, and the realtime subprotocols. Each must be an explicit config value pinned to its current value per app, with a test that fails if it moves.
2. **Interaction features are welded to Phean's `tasks` table.** Sessions, questions, answers, links, operators and delegation are JSONB columns and checks on `tasks`, changed under `SELECT ... FOR UPDATE` in a 1,218-line `tasks.ts`. Extracting them as generic `input_requests` and `sessions` tables means a data migration of live questions and a rewrite of `collectAnswers`' exactly-once query. Do this after the P0 extraction, not with it.
3. **Hidden coupling in "generic" code.** `toolAllowed` hard-codes `task:write`; `eventUrl` switches on product actions; `recordEvents` calls `trackActorWatches`; `tenantAction` calls `routes.workspace`; `handler.ts` imports the product's tool list and guidance; `server/web.ts` imports the workflow. Each is small, but together they mean no core file can move until its extension point exists.
4. **Type safety across the config boundary.** `Action`, `EventAction`, `EntityType`, `WebhookTopic` and `IdPrefix` are literal unions that `assertCan(ctx, "goal:decide")` checks at compile time today. A framework configured with strings at runtime loses that unless the config is generic (`defineApp<const C>()`) and the helpers are typed from it. Getting this wrong trades a compile error for a production `forbidden`.
5. **Pinned, fast-moving dependencies.** `@better-auth/mcp`, `@better-auth/oauth-provider` and `@better-auth/cimd` are pinned at 1.7.29, `@modelcontextprotocol/server` at 2.4.0, on Next 16 (whose conventions AGENTS.md warns differ from older versions). `createAuth` reaches into provider internals (`customAccessTokenClaims`, `disabledPaths`, hooks on `/oauth2/authorize`, direct writes to `oauth_resource`). A framework multiplies the cost of every upstream break, so it needs its own OAuth conformance suite (the existing `tests/oauth*.test.ts` and `e2e/oauth.spec.ts` are the start).
6. **Security invariants that live in convention.** "Never accept a tenant id from tool input", "every query goes through `inTenant`", "every credential path goes through `resolvePrincipal`", "every outbound call goes through `assertWebhookUrlSafe`", "log only through `recordEvents`". Today they are AGENTS.md rules backed by `tests/isolation.test.ts`. Once product teams write services against a framework, they need enforcement: a lint rule against raw tenant-table queries, a tenant-bound `db` wrapper, and the isolation suite shipped as a conformance test.
7. **Vercel assumptions in core.** `waitUntil`, `upgradeWebSocket`, `attachDatabasePool`, Vercel Cron's `CRON_SECRET` header, Vercel Blob and the `VERCEL_*` variables in `appUrl()` sit in files that would become core. Either the framework declares Vercel as its platform or these go behind a small runtime adapter. Deciding late means doing it twice.
