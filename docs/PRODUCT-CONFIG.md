# Product config reference

A BYO product configures the framework once, in `src/byo.ts`, with `defineProduct`. Every server entry point imports that module: route files, server actions, scripts, and the vitest `setupFiles`. `defineProduct` checks the matrix when the process starts, so a typo fails at boot instead of showing up later as a silent denial.

```ts
import { defineProduct } from "@byo/core/product";
import { CORE_ACTIONS } from "@byo/core/lib";

const ACTIONS = [...CORE_ACTIONS, "notes:read", "note:write", "note:publish"] as const;

export const PRODUCT = defineProduct({
  name: "Notes",
  id: "notes",
  version: "1.0.0",
  tokenPrefix: "nts_",
  headerPrefix: "Notes",
  envPrefix: "NOTES",
  tenantNoun: "notebook",
  actions: ACTIONS,
  readAction: "notes:read",
  writeAction: "note:write",
  permissions: { /* every role in POLICY_ROLES */ },
  denials: { "note:publish": "Only a person can publish a note." },
  events: { topics: ["notes"], topicsOf: (action) => (action.startsWith("note.") ? ["notes"] : []), watchedEntityTypes: ["note"] },
  paths: {},
  linkOf: (slug, id) => (id.startsWith("n_") ? `/w/${slug}/notes/${id}` : null),
});
```

## Identity

**Persistent** means the value is written into stored data or into clients' configuration, so it must not change once the product is live.

| Field | Phean | NewsDelta | Persistent | What it controls |
| --- | --- | --- | --- | --- |
| `name` | `Phean` | `NewsDelta` | no | Messages, the OAuth app name, the two-factor issuer |
| `id` | `phean` | `newsdelta` | **yes** | MCP server name, the payload `type` (`<id>.events`), OAuth scopes (`<id>:read`, `<id>:write`, `<id>:admin`), and the key derivation for stored webhook secrets |
| `version` | package version | package version | no | MCP `serverInfo` |
| `tokenPrefix` | `phn_` | `ndx_` | **yes** | Fixed agent keys |
| `headerPrefix` | `Phean` | `NewsDelta` | **yes** | `<P>-Signature`, `<P>-Webhook-Id`, `<P>-Delivery-Id`, `<p>-agent-name`. Webhook custom headers may not start with `<P>-` |
| `envPrefix` | `PHEAN` | `NEWSDELTA` | yes | `<E>_APP_URL`, `<E>_WEBHOOK_KEY`, `<E>_PLATFORM_ADMINS`, `<E>_BLOB_DRIVER`, `<E>_WEBHOOK_ALLOW_PRIVATE`, `<E>_OAUTH_REGISTER_LIMIT`, `<E>_OAUTH_AUTHORIZE_LIMIT`, `<E>_EMAIL_FROM` |
| `tenantNoun` | `workspace` | `newsroom` | no | Messages, and the tenant's key in `whoami` |

## Authorization

| Field | What it is |
| --- | --- |
| `actions` | Every action the product authorizes. It must include `CORE_ACTIONS` (`agent:connect`, `agent:manage`, `agent:issue_key`, `agent:delegate`, `webhook:manage`, `member:manage`) |
| `permissions` | `Record<PolicyRole, actions[]>` for `owner`, `admin`, `member`, `platform_admin`, `agent_read`, `agent_write`, `agent_admin` and `system` |
| `readAction` | Lets a role read the tenant. Read-only MCP tools need it |
| `writeAction` | Lets a role call any tool that is not read-only. Read agents lack it, so their `tools/list` shows only read-only tools |
| `denials` | A message per action, telling an agent what to do instead of what it was refused |

`grantableLevels(role)`: a role that holds `agent:manage` can grant Admin. Every other role stops at Write.

## Events

| Field | Required | What it does | Phean | NewsDelta |
| --- | --- | --- | --- | --- |
| `topics` | yes | What webhooks subscribe to | `decisions`, `tasks`, `goals`, `memory`, `pipelines`, `comms` | `inbox`, `requests`, `newsroom`, `stories` |
| `topicsOf(action)` | yes | An event's topics; with none, the event is never delivered | by action prefix | `lib/activity.ts` |
| `watchedEntityTypes` | yes | What agents follow automatically; `[]` turns watches off | `task`, `goal`, `memory` | `[]` |
| `related(event)` | no | Extra objects an event concerns | goal of a task (`in_watched_goal`), task of a memory (`about_watched_task`) | none |
| `direct(event, agentId, inTopics)` | no | Reasons that apply whatever the agent watches | `asked_by_you`, `your_comms_account` | none |
| `addressed` | no | Actions addressed to one agent, with the reason it hears them. The event's `data.toAgentId` names it. It hears the event whatever its topics, and its parent hears it too | handoffs `handed_to_you`, messages `messaged_you`, queue wake-ups | none |
| `quietActions` | no | Actions `listActivity` leaves out: signals to one agent | queue and usage wake-ups | none |
| `routineNote(event)` | no | A mark and a line of advice in the text sent to a Claude Code routine | `RETRY n` on a resent handoff | none |
| `onRecorded(ctx, events)` | no | Runs in the same transaction, after routing: queue push notifications, wake an engine | pushes, Smart Queues | none |
| `stickyWatchReasons` | no | Watch reasons that deliver every later change, also to the parent of the agent that holds the watch | `{ handoff: "handed_off_by_you" }` | none |
| `unwatchActions` | no | Actions that end every watch on their entity | `["memory.forgotten"]` | none |
| `scopeAllReasons(topics)` | no | The reason a scope `all` listener hears an event nothing else covered | default `["workspace"]` | `topics.map(t => "topic:" + t)` |
| `defaultScope` | no | Scope when `register_webhook` names none | `related` | `all` |
| `describeWatched(ctx, type, ids)` | when anything is watchable | Titles for `list_watches`, and the check that a watched id exists in the tenant | tasks, goals, memories | none |

## Agents and invites

| Field | What it does | Phean | NewsDelta |
| --- | --- | --- | --- |
| `agents.openClaims(ctx, agentIds)` | How much open work each agent and its sub-agents hold. The approval dialog shows it, so a person reconnects the right agent | claimed tasks | none |
| `invites.tokenPattern`, `invites.isOpen(db, token)` | Turns on join addresses (`/mcp/join/<token>`): connecting and accepting an invite are one step. The invites themselves are the product's | `phi_` guest invites | none |

## Options outside the config

Some choices need the running app, so they are arguments, not config.

| Where | Option | What it does |
| --- | --- | --- |
| `lazyAuth(db, baseUrl?, options)` | `plugins` | More Better Auth plugins (a desktop app's sign-in) |
| | `onPasswordReset`, `onAccountCreated`, `onProviderSignIn`, `onTenantCreated` | Listeners. A failing one is logged and never breaks the sign-in |
| `createMcpEndpoint` | `skills` | `() => loadSkills(dir)`: the product's agent skills, served over MCP |
| | `onToolCall(ctx, call)` | Every tool call and skill load, with the agent's first call ever and first of each day, for usage counts |
| `createWebRuntime` | `onPlatformAccess(viewer, tenant)` | Refuse or record a platform admin opening a tenant they do not belong to |
| `createTenantDeletion` | `action`, `tables`, `counts`, `onDeleted` | Deleting a tenant. See [GETTING-STARTED.md](GETTING-STARTED.md#7-let-the-owner-delete-a-tenant) |

## Paths and links

| Field | Default | What it is |
| --- | --- | --- |
| `paths.mcp(slug?)` | `/mcp`, `/mcp/w/<slug>` | MCP endpoints, which are also the OAuth resources |
| `paths.mcpJoin(token)` | `/mcp/join/<token>` | An invite's join address, when the product has `invites` |
| `paths.agentWebhook(slug, agentId)` | `<tenant>/agents/<agentId>/webhook` | Where a person adds or finishes an agent's webhook |
| `paths.approve` | `/oauth/approve` | The approval dialog |
| `paths.signIn` | `/sign-in` | Sign-in. Two-factor is at `<signIn>/two-factor` |
| `paths.tenant(slug)` | `/w/<slug>` | The tenant's home, and what `revalidatePath` refreshes |
| `paths.tenants` | `/<tenantNoun>s` | The viewer's list of tenants (`/workspaces`, `/newsrooms`) |
| `paths.app` | `/w` | The way into the app: `openLastTenant` sends the viewer to the tenant they last opened, else the list. The cookie is `<id>-<tenantNoun>` (`phean-workspace`) |
| `linkOf(slug, id)` | none | Path of the thing an id names, used by `withUrls` on every tool result |
| `eventPath(slug, event)` | tenant home | Link in a webhook payload |

## Environment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | `postgres://…`, `pglite:./.data/pglite` (the local default) or `pglite:memory` |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Better Auth. The URL falls back to `<E>_APP_URL`, then to the Vercel URLs |
| `GITHUB_CLIENT_ID` and `_SECRET`, `GOOGLE_CLIENT_ID` and `_SECRET` | Optional sign-in providers |
| `BLOB_READ_WRITE_TOKEN` | Private Vercel Blob. Without it, bytes are stored in the database |
| `CRON_SECRET` | Authorizes the cron routes. Vercel previews and production refuse every cron call without it; only a local server may do without |
