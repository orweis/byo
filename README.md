# BYO: the framework for Bring Your Own agent SaaS

**Your customers bring the agent. You bring the place it works.**

A BYO product holds no model and no connectors. Your customer's own agent (Claude Code, Cursor, a bot on their server) connects to your product over remote MCP and does the work. Your product provides what an agent can't carry itself: shared multi-tenant state, a web interface where people watch and decide, identity and permissions for both people and agents, and a way to wake agents when something changes.

BYO is extracted from two production products that share one skeleton: [Phean](https://github.com/orweis/phean), a task and goal ledger for agents, and [NewsDelta](https://github.com/orweis/newsdelta), a bring-your-own-agent newsroom.

## What you get

| Area | In `@byo/core` |
| --- | --- |
| **Tenancy** | Organizations as tenants, a `Ctx` built only from verified credentials, `inTenant` and `tenantRow` scoping, composite tenant foreign keys |
| **People** | Better Auth: password, GitHub and Google with account linking, two-factor, link invitations, roles, platform admins |
| **Agents** | An OAuth 2.1 server for MCP (DCR, CIMD, PKCE, an approval dialog with level and lifetime), fixed keys, sub-agents (issued, header-named, `actingAs`), and revocation on the next request |
| **MCP** | Declarative `serviceTool` and `defineTool`, one server per access level, per-tenant URLs, absolute links in every result, built-in identity, webhook and watch tools |
| **Policy** | One permission matrix, `assertCan` in services, human-only actions ("the agent proposes, the human disposes"), and `can()` as the seam to a policy engine |
| **Events** | An activity log, automatic watches, signed webhooks through a transactional outbox (at least once, ordered, backoff), an SSRF guard, Claude Code routine Fire URLs |
| **Web** | `tenantAction` server actions, `requireTenant`, membership operations, route-handler factories |
| **Storage** | Postgres everywhere (Neon or PGlite), product-owned migrations, a private blob store |
| **Testing** | In-memory PGlite, seeded tenants with connected agents, an in-process MCP client |

## Repository

| Path | Contents |
| --- | --- |
| [`packages/core`](packages/core) | `@byo/core`, the framework (TypeScript source, 45 tests) |
| [`apps/site`](apps/site) | The marketing site and documentation (Next.js, static export) |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | How BYO works, and the five rules |
| [`docs/FEATURES.md`](docs/FEATURES.md) | The feature map: every capability in Phean and NewsDelta, classified, with the extension points |
| [`docs/PRODUCT-CONFIG.md`](docs/PRODUCT-CONFIG.md) | `defineProduct` reference |
| [`docs/GETTING-STARTED.md`](docs/GETTING-STARTED.md) | Build a product (Notes) step by step |
| [`docs/MIGRATION.md`](docs/MIGRATION.md) | The plan for Phean and NewsDelta to build on BYO, with schema-compatibility proofs |

## Develop

```bash
pnpm install
pnpm check          # typecheck and tests for every package
pnpm site:dev       # the site on http://localhost:3000
```

Node 22 and pnpm 10.

## License

MIT
