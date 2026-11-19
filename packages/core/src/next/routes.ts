import { sql } from "drizzle-orm";

import type { Db } from "../db/client";
import { dispatchDue, pruneDeliveries } from "../webhooks/dispatch";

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
    try {
      await getDb().execute(sql`select 1`);
      return Response.json({ status: "ok", database: "ok", latencyMs: Math.round(performance.now() - started) });
    } catch (error) {
      console.error("Health check failed", error);
      return Response.json({ status: "error", database: "unreachable" }, { status: 503 });
    }
  };
}

/** Whether a cron request carries `Authorization: Bearer $CRON_SECRET`; without the secret only non-production accepts. */
export function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  return secret ? request.headers.get("authorization") === `Bearer ${secret}` : process.env.VERCEL_ENV !== "production";
}

/**
 * The safety net behind the after-commit kick: Vercel Cron calls this every minute to send
 * retries whose backoff has passed and anything a kick missed, and to prune old deliveries.
 */
export function webhookDispatchRoute(getDb: () => Db) {
  return async (request: Request): Promise<Response> => {
    if (!isAuthorizedCron(request)) return new Response("Unauthorized", { status: 401 });
    const db = getDb();
    const report = await dispatchDue(db);
    await pruneDeliveries(db);
    return Response.json(report);
  };
}
