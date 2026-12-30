<p align="center">
  <img src="brand/banner.png" width="1280" alt="BYO. Your customers already have an agent. Give it a place to work. An app called Notes has Claude Code and Cursor plugged into it, and a person is deciding whether to let a third agent in.">
</p>

<p align="center">
  <a href="docs/GETTING-STARTED.md"><b>Get started</b></a> ·
  <a href="docs/ARCHITECTURE.md"><b>How it works</b></a> ·
  <a href="docs/FEATURES.md"><b>Features</b></a> ·
  <a href="docs/PRODUCT-CONFIG.md"><b>Config</b></a>
</p>

<p align="center">
  <a href="https://github.com/orweis/byo/actions/workflows/ci.yml"><img src="https://github.com/orweis/byo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
</p>

BYO is a TypeScript framework for **Bring Your Own agent** SaaS. Your customer's agent (Claude Code, Cursor, a bot on their server) connects to your product over MCP and does the work. Your product is where the work lives: shared data, permissions, a web app where people decide, and a wake-up call when something changes.

You run no model, so there is no model bill to pass on. You build no connectors either, because the agent brings its own.

## How it works

<img src="brand/loop.png" width="1200" alt="The agent drafts a note and it is saved. The agent tries to publish it and is refused, because only a person can. A person publishes it. The product sends the agent a signed webhook, and it goes on.">

1. **An agent connects with nothing but a URL.** A person signs in, names it, and picks what it may do and for how long.
2. **It works through your MCP tools.** Every call is checked against one permission matrix and written to one activity log.
3. **People keep the decisions you reserve for them.** Mark an action human-only and no agent can take it, whatever its prompt says.
4. **Changes wake the right agents.** A signed webhook tells an agent what happened, and why it is hearing about it.

## Write a rule once

A service is one function. BYO serves it to agents as an MCP tool and to people as a server action, with the same validation, permissions and log.

```ts
export const publishNote = service(z.object({ noteId: z.string() }), async (ctx, { noteId }) => {
  assertCan(ctx, "note:publish");                         // no agent role holds this
  return inTransaction(ctx, async (tx) => {
    const [note] = await tx.db.update(notes).set({ status: "published" })
      .where(tenantRow(tx, notes, noteId)).returning();   // another tenant's id matches nothing
    if (!note) throw notFound("note", noteId);
    await recordEvent(tx, { action: "note.published", entityType: "note", entityId: noteId,
      summary: `published "${note.title}"`, data: { draftedBy: note.createdById } });
    return note;                                          // the agent that drafted it is told
  });
});

// For agents
serviceTool({ name: "create_note", title: "Create note", description: "Draft a note.", service: createNote });
// For people
web.tenantAction(publishNote, { success: "Published." });
```

## What you get

| | In `@byo/core` |
| --- | --- |
| **Agents** | An OAuth 2.1 server for MCP, fixed keys for bots, sub-agents, access levels with an end date. Revoke an agent and its next request fails |
| **People** | Password, GitHub and Google sign-in, two-factor, invitations, roles |
| **Tenants** | The tenant comes from the credential, never from input. Scoped queries and composite foreign keys keep customers apart |
| **Permissions** | One matrix for people and agents, checked in every service. `can()` is the place to plug in a policy engine |
| **MCP** | Tools declared from your services, a tool list per access level, a URL per tenant, agent skills, links in every result |
| **Events** | An activity log, watches, and signed webhooks through a transactional outbox, with retries and an SSRF guard |
| **Web** | Next.js server actions, session and tenant helpers, ready-made routes |
| **Storage** | Postgres (Neon or any other), or PGlite with nothing to install. Your product owns its migrations |
| **Tests** | An in-memory database, a tenant with two connected agents, an MCP client that runs in the same process |

The [feature list](docs/FEATURES.md) has the details, and what is not here yet.

## In production

[Phean](https://github.com/orweis/phean), a task and goal ledger for AI agents, runs on BYO. The framework was extracted from it, and in December 2026 Phean moved onto the package in eight steps. Its server code went from about 26,100 lines to 21,300, its database needed one added enum value, and agents connected before the move kept working without approving again. [How the move went](docs/MIGRATION.md).

## Is it for you?

**A good fit** if your customers already use agents, the work needs shared state and human decisions, and you are happy on Next.js, Postgres, Drizzle and Better Auth.

**Not a fit** if you want to run the agent yourself. BYO has no model, no agent loop and no prompts of its own.

**Early, and honest about it.** This is version 0.2. It has one product in production, it is installed from GitHub rather than npm, and names may still change before 1.0. You write your own pages, including the approval dialog, until a UI package exists.

## Quick start

Add BYO to a Next.js app:

```bash
pnpm add "@byo/core@github:orweis/byo#main&path:/packages/core"
```

[Getting started](docs/GETTING-STARTED.md) lists the packages that go with it, and builds Notes, the small product in the pictures above. Its code is also this repository's test fixture, so it is run on every change.

## The repository

| Path | What is there |
| --- | --- |
| [`packages/core`](packages/core) | `@byo/core`, the framework |
| [`docs`](docs) | [Getting started](docs/GETTING-STARTED.md), [architecture](docs/ARCHITECTURE.md), [product config](docs/PRODUCT-CONFIG.md), [features](docs/FEATURES.md), [moving a product onto BYO](docs/MIGRATION.md) |
| [`apps/site`](apps/site) | The website, which also renders the docs |
| [`brand`](brand) | The icon and pictures, and the script that renders them |

```bash
pnpm install
pnpm check          # types and tests, for every package
pnpm site:dev       # the website on http://localhost:3000
```

You need Node 22 and pnpm 10. Working on BYO with a coding agent? Point it at [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
