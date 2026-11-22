import { TENANT_SLUG_PATTERN } from "./limits";

/**
 * The tenant a person last opened, remembered in a cookie so the app's way in (`paths.app`, `/w`)
 * can take them straight back. It only names a slug: `openLastTenant` still checks the person can see
 * that tenant. Write it from the tenant layout as it renders (a client effect), never from the proxy:
 * the proxy cannot tell a prefetch of a link scrolled into view from a page the person opened.
 */
export const LAST_TENANT_MAX_AGE = 60 * 60 * 24 * 365;

/** The cookie's name: `<product id>-<tenant noun>` ("phean-workspace"), so products never share one. */
export const lastTenantCookieName = (productId: string, tenantNoun: string) => `${productId}-${tenantNoun}`;

const SLUG = new RegExp(`^${TENANT_SLUG_PATTERN}$`);

/** Whether a value read back from the cookie can be a tenant slug at all. */
export function isTenantSlug(value: string | undefined): value is string {
  return value !== undefined && SLUG.test(value);
}

/** The `document.cookie` string that remembers a tenant. */
export function lastTenantCookie(name: string, slug: string, secure: boolean): string {
  return [`${name}=${slug}`, "Path=/", `Max-Age=${LAST_TENANT_MAX_AGE}`, "SameSite=Lax", ...(secure ? ["Secure"] : [])].join("; ");
}
