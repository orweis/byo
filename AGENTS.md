# Working on BYO

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. BYO is a framework: Phean runs on it in production, pinned to a commit, so every change reaches it the next time that commit moves.

- `pnpm check` must pass before every commit. Run tests shuffled (`pnpm --filter @byo/core exec vitest run --sequence.shuffle`) when you add a database test.
- **Never change a persistent identifier**: table or column names in `packages/core/src/schema`, the derivations from `id` (HKDF salt, OAuth scopes, payload `type`), `tokenPrefix`, the header names. A schema change must stay additive. Products diff it into their own migrations, so prove it the way `docs/migration/` does.
- Nothing names a product. Product strings come from `product()` (`name`, `id`, `headerPrefix`, `env()`). Grep for "Phean" before you commit; only docs may mention them.
- `src/lib` is client-safe: no `node:` imports, no database. `oauth-consent.ts` reads `product()` and is called on the server only.
- Services are `service(schema, run)`, check `assertCan`, filter with `inTenant`/`tenantRow`, and log through `recordEvents` inside `inTransaction`. Adapters stay thin.
- Nothing opens the database at import time (`lazyDb`, `lazyAuth`).
- The Notes fixture (`packages/core/tests/fixture`) is both the test product and the docs' example. Keep `docs/GETTING-STARTED.md` in step with it, and the pictures in `brand/`, which show the same product.
- The pictures use one colour for each part: coral is an agent, blue is the product, black is a person. Change an SVG in `brand/`, then run `brand/render.mjs`.
- Claims in the readme and on the site have to be true of `packages/core` today. What is planned goes in the "Not here yet" part of `docs/FEATURES.md`.
