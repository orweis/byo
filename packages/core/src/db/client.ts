import type { PGlite } from "@electric-sql/pglite";
import { attachDatabasePool } from "@vercel/functions";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool } from "pg";

import { openPglite } from "./pglite";
import { isPostgresUrl, postgresConnectionString, resolveDatabaseUrl } from "./url";

/**
 * Driver-agnostic database handle: node-postgres in production, PGlite locally and in tests. The
 * framework's services take any schema; a product's own `Db` (typed with its full schema) is one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PgDatabase<PgQueryResultHKT, any>;
export type TypedDb<S extends Record<string, unknown>> = PgDatabase<PgQueryResultHKT, S>;

export interface Database<S extends Record<string, unknown>> {
  /** Opens a database for `url` (see `url.ts` for the forms). */
  createDb: (url: string) => TypedDb<S>;
  /** Wraps an open PGlite client (tests). */
  createPgliteDb: (client: PGlite) => TypedDb<S>;
  /** The process's shared database, opened on first use from DATABASE_URL. */
  getDb: () => TypedDb<S>;
  /**
   * The shared database, opened on first property access. For module-level singletons (like the
   * auth instance) that `next build` evaluates in several workers, where no connection should be made.
   */
  lazyDb: TypedDb<S>;
}

/**
 * The product's database helpers, typed with its full schema (the framework's tables plus its own).
 * Nothing connects at import time: `next build` runs without a database.
 */
export function createDatabase<S extends Record<string, unknown>>(schema: S, options: { cacheKey?: string } = {}): Database<S> {
  const createDb = (url: string): TypedDb<S> => {
    if (isPostgresUrl(url)) {
      const pool = new Pool({ connectionString: postgresConnectionString(url), max: 10, idleTimeoutMillis: 5_000 });
      // Lets Vercel Fluid compute release idle clients before a function instance is suspended.
      attachDatabasePool(pool);
      return drizzlePg(pool, { schema }) as unknown as TypedDb<S>;
    }
    return drizzlePglite(openPglite(url), { schema }) as unknown as TypedDb<S>;
  };
  const createPgliteDb = (client: PGlite) => drizzlePglite(client, { schema }) as unknown as TypedDb<S>;

  // Cached on globalThis so dev-mode module reloads and separate route bundles share one connection
  // (PGlite in particular must not open the same data directory twice).
  const key = options.cacheKey ?? "__byoDb";
  const store = globalThis as unknown as Record<string, TypedDb<S> | undefined>;
  const getDb = () => (store[key] ??= createDb(resolveDatabaseUrl()));

  const lazyDb = new Proxy({} as TypedDb<S>, {
    get(_target, property) {
      const db = getDb();
      const value: unknown = Reflect.get(db, property, db);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  return { createDb, createPgliteDb, getDb, lazyDb };
}
