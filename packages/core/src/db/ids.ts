import { randomBytes } from "node:crypto";

// Crockford base32, lowercase: unambiguous when read aloud or copied by an agent.
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/**
 * Prefixes the framework's own rows use. Products add theirs ("t" for tasks, "st" for stories);
 * a prefix is how `withUrls` and `/w/<slug>/link/<id>` know what an id names.
 */
export const CORE_ID_PREFIXES = { agent: "ag", webhook: "wh", realtimeStream: "rs" } as const;

/** A new id: `<prefix>_` and 12 random base32 characters (60 bits). */
export function newId(prefix: string): string {
  if (!/^[a-z]{1,4}$/.test(prefix)) throw new Error(`An id prefix is 1 to 4 lowercase letters, not "${prefix}".`);
  let suffix = "";
  for (const byte of randomBytes(12)) suffix += ALPHABET[byte & 31];
  return `${prefix}_${suffix}`;
}
