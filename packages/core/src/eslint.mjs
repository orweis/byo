/**
 * The BYO boundary rules for a product's flat ESLint config:
 *
 *   import { byoBoundaries } from "@byo/core/eslint";
 *   export default defineConfig([...nextVitals, ...byoBoundaries(), globalIgnores([...])]);
 *
 * Pages, components and `src/lib` never reach the database: a page or route that needs it without a
 * tenant context calls a bound entry point in `src/server/entry.ts` (or the web runtime's
 * `ownMemberships` / `personContext`). `src/lib` is client-safe, so it also never imports server code.
 * Plain JavaScript, so `eslint.config.mjs` imports it without a TypeScript loader.
 */

/** Modules that open or query the database. */
export const DATABASE_MODULES = ["@/server/db", "@/server/db/*", "**/server/db/*", "drizzle-orm", "drizzle-orm/*", "pg", "@electric-sql/*", "@vercel/postgres", "@byo/core/db", "@byo/core/schema"];

/**
 * @param {{ database?: string[], ui?: string[], lib?: string[], server?: string[] }} [options]
 *   `database`: extra modules to forbid; `ui`: globs of page and component files (default
 *   `src/app/**`, `src/components/**`); `lib`: globs of client-safe files (default `src/lib/**`);
 *   `server`: the server modules `lib` may not import.
 */
export function byoBoundaries(options = {}) {
  const database = {
    group: [...DATABASE_MODULES, ...(options.database ?? [])],
    message: "Pages, components and lib never touch the database. Call a service in src/server/domain, or a bound entry point in src/server/entry.ts.",
  };
  const server = {
    group: options.server ?? ["@/server", "@/server/*", "**/server/*", "@byo/core/domain", "@byo/core/auth", "@byo/core/mcp", "@byo/core/webhooks", "@byo/core/next", "@byo/core/storage"],
    message: "src/lib is client-safe and must not import server code.",
  };
  return [
    { files: options.ui ?? ["src/app/**", "src/components/**"], rules: { "no-restricted-imports": ["error", { patterns: [database] }] } },
    { files: options.lib ?? ["src/lib/**"], rules: { "no-restricted-imports": ["error", { patterns: [database, server] }] } },
  ];
}
