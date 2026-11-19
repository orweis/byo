# @byo/core

The framework for Bring Your Own agent SaaS products. See the [repository README](../../README.md) and [docs](../../docs).

```ts
import { defineProduct } from "@byo/core/product";            // configure once, in src/byo.ts
import { createDatabase } from "@byo/core/db";
import { service, assertCan, recordEvent, inTransaction, tenantRow } from "@byo/core/domain";
import { createMcpEndpoint, coreTools, serviceTool } from "@byo/core/mcp";
import { lazyAuth, deploymentVerifier } from "@byo/core/auth";
import { createWebRuntime, healthRoute, webhookDispatchRoute } from "@byo/core/next";
```

Ships TypeScript source: add `transpilePackages: ["@byo/core"]` to `next.config.ts`.

```bash
pnpm check                    # tsc and vitest (in-memory PGlite)
pnpm db:generate:fixture      # regenerate the Notes fixture's migrations after a schema change
```
