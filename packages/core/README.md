# @byo/core

The framework for SaaS where customers bring their own agent. The [repository's readme](https://github.com/orweis/byo#readme) says what it is for, and [Getting started](https://github.com/orweis/byo/blob/main/docs/GETTING-STARTED.md) builds a product with it.

```bash
pnpm add "@byo/core@github:orweis/byo#main&path:/packages/core"
```

It is TypeScript source, which your bundler compiles: add `transpilePackages: ["@byo/core"]` to `next.config.ts`. Vitest and tsx read it as it is. Plain Node and Playwright do not, since they never compile files in `node_modules`.

```ts
import { defineProduct } from "@byo/core/product";            // configure once, in src/byo.ts
import { createDatabase, migrateDatabase } from "@byo/core/db";
import { service, assertCan, recordEvent, inTransaction, tenantRow } from "@byo/core/domain";
import { createMcpEndpoint, coreTools, serviceTool } from "@byo/core/mcp";
import { lazyAuth, deploymentVerifier } from "@byo/core/auth";
import { createWebRuntime, healthRoute, webhookDispatchRoute } from "@byo/core/next";
import { createTestDb, seedWorkspace, connectMcpClient } from "@byo/core/testing";
import { byoBoundaries } from "@byo/core/eslint";
```

[Architecture](https://github.com/orweis/byo/blob/main/docs/ARCHITECTURE.md#packages) lists what each import holds.

## Working on it

```bash
pnpm check                    # tsc and vitest (in-memory PGlite)
pnpm db:generate:fixture      # regenerate the Notes fixture's migrations after a schema change
```
