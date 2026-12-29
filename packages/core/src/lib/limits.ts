/** Field limits the framework's schemas use; products spread these into their own `LIMITS`. */
export const CORE_LIMITS = {
  name: 80,
  slug: 40,
  url: 2000,
  purpose: 200,
  headerValue: 2000,
  webhookSecret: 200,
  webhookSecretMin: 16,
  passwordMin: 8,
  passwordMax: 128,
} as const;

/**
 * A tenant's URL slug, as a pattern source rather than a RegExp so forms can use it too: the escaped
 * hyphen keeps it valid under the `v` flag browsers apply to the HTML `pattern` attribute.
 */
export const TENANT_SLUG_PATTERN = `[a-z0-9](?:[a-z0-9\\-]{0,${CORE_LIMITS.slug - 2}}[a-z0-9])?`;

/** A slug suggestion for a name: "Acme Corp." becomes "acme-corp", "Café Zürich" "cafe-zurich". */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, CORE_LIMITS.slug)
    .replace(/-+$/, "");
}
