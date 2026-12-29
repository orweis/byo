import type { Db } from "../db/client";
import { pingDatabase } from "../db/raw";
import { dispatchDue, pruneDeliveries } from "../webhooks/dispatch";
import { cronUnauthorized, isAuthorizedCron } from "./cron";

/**
 * Route handler factories, so each of the app's route files is one line:
 *
 *   // app/api/health/route.ts
 *   export const GET = healthRoute(getDb);
 *
 * The OAuth and MCP routes come from `@byo/core/auth` (`authRouteHandler`, `authServerMetadataRoute`,
 * `tenantResourceMetadata`) and `@byo/core/mcp` (`createMcpEndpoint`).
 */

/** Liveness plus a database round trip, for uptime checks and post-deploy smoke tests. */
export function healthRoute(getDb: () => Db) {
  return async (): Promise<Response> => {
    const started = performance.now();
    if (!(await pingDatabase(getDb()))) return Response.json({ status: "error", database: "unreachable" }, { status: 503 });
    return Response.json({ status: "ok", database: "ok", latencyMs: Math.round(performance.now() - started) });
  };
}

/**
 * The safety net behind the after-commit kick: Vercel Cron calls this every minute to send
 * retries whose backoff has passed and anything a kick missed, and to prune old deliveries.
 */
export function webhookDispatchRoute(getDb: () => Db) {
  return async (request: Request): Promise<Response> => {
    if (!isAuthorizedCron(request)) return cronUnauthorized();
    const db = getDb();
    const report = await dispatchDue(db);
    await pruneDeliveries(db);
    return Response.json(report);
  };
}
