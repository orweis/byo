# Moving a product onto BYO

Phean was the first product to move, in December 2026. This is how it went, and the order to follow if you have an app of your own to move. To start a new product, read [GETTING-STARTED.md](GETTING-STARTED.md) instead.

## How it went

BYO's tables, services and OAuth server came out of Phean, so the move swapped Phean's copies for the package without changing what it does.

| | |
| --- | --- |
| Pull requests | 8, each one able to ship and be reverted alone |
| Phean's server code | about 26,100 lines before, 21,300 after |
| Database | one statement: [`ALTER TYPE actor_type ADD VALUE 'system'`](migration/phean-0035_byo_core.sql) |
| Agents connected before it | kept working, with no new approval |
| Webhook receivers | kept working: same headers, same signatures, same payloads |

Two checks did the most to make it safe:

- **The schema diff.** drizzle-kit compared Phean's tables, combined with `@byo/core/schema`, against its committed migrations. One statement came out, so nothing else could surprise the live database.
- **Old and new side by side.** Before Phean's event routing was deleted, both versions ran on 40,000 random events. They agreed on every recipient and every reason.

## What must not change

These values are written into stored data or into other people's code. BYO derives each from your config, so set the config to what you use today.

| What | Comes from | In Phean |
| --- | --- | --- |
| The key that encrypts stored webhook secrets | `id` | `phean` |
| OAuth scopes | `id` | `phean:read` and so on |
| Prefix of fixed agent keys | `tokenPrefix` | `phn_` |
| Header names | `headerPrefix` | `Phean-Signature` and so on |
| Environment variables | `envPrefix` | `PHEAN_*` |
| The tenant's key in webhook payloads | `tenantNoun` | `workspace` |
| The last-tenant cookie | `id` and `tenantNoun` | `phean-workspace` |

Phean keeps a test that fails if one of them moves. Write that test first.

## The steps

One pull request each. The whole test suite passes before each merge.

1. **Configure.** Add the package and `src/byo.ts`, filled from the constants you have. Nothing runs through it yet.
2. **Tables.** Re-export `@byo/core/schema` in place of your copies, and generate the migration. Read every statement in it. If it changes or drops anything, stop and find out why.
3. **Database and kernel.** The client, `service`, `Ctx`, policy, errors and rate limits.
4. **Agents and sign-in.** The step with the most risk, so let it ship alone. On the preview, connect a new agent, reconnect an old one, and revoke both.
5. **Events and webhooks.** Run your routing and the framework's on the same random events before you delete yours.
6. **MCP.** Compare `tools/list` at each access level before and after. Agents' prompts depend on names and descriptions, so where your wording is richer, `exclude` the built-in tool and keep yours.
7. **Web.** Sessions, members, tenant deletion, settings, route handlers and `byoBoundaries()`.
8. **Tests.** Your helpers re-export `@byo/core/testing`. A suite that needs more than new imports is telling you that behaviour changed.

After each release, check that an agent connected earlier still works, and that webhooks still arrive.

## What we learned

- **Hook up `onRecorded` when agents move.** The framework records events of its own, such as an agent being revoked. If your push notifications or engines listen in your copy of `recordEvents`, they miss them.
- **Playwright cannot import `@byo/core`.** It does not compile TypeScript in `node_modules`. Tests that play a webhook receiver should check the signature with their own code, which also makes them a better test.
- **Migrate past the pooler.** A lock taken through Neon's pooler seemed to outlive its deploy and hold up the next one, for half an hour at worst. `migrateDatabase` now connects to the database directly.
- **Squash merges and stacked branches do not mix quietly.** After the lower pull request merges, merge `main` into the next one and check that its files did not change.

## Working on both sides

- **Pin a commit**: `"@byo/core": "github:orweis/byo#<commit>&path:/packages/core"`. Moving the pin is a release, so test it like one.
- **While you change both**, point at a clone with `"@byo/core": "link:../byo/packages/core"`, and never commit that.
- **Fix a bug where the code lives.** Before its step, that is both repositories. After it, only BYO.
