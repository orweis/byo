import { TENANT_SLUG_PATTERN } from "./lib/limits";
import { product } from "./product";

/** Environment readers. Product-specific variables are `<ENV_PREFIX>_<NAME>` (see `Product.env`). */

/** Public base URL of this deployment, used for auth callbacks and links handed to agents. */
export function appUrl(): string {
  const explicit = process.env.BETTER_AUTH_URL ?? product().env("APP_URL");
  if (explicit) return explicit.replace(/\/$/, "");
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return `http://localhost:${process.env.PORT ?? 3000}`;
}

/**
 * An MCP endpoint's address: the audience of its OAuth tokens and the resource they are requested for.
 * With a slug, the tenant's own URL, which clients that keep one login per URL need for a second
 * tenant. Either way the agent's row, not the address, decides the tenant; the address must agree.
 */
export function mcpResourceUrl(slug?: string): string {
  return `${appUrl()}${product().paths.mcp(slug)}`;
}

const TENANT_SLUG = new RegExp(`^${TENANT_SLUG_PATTERN}$`);

/** An invite's MCP address: the shared endpoint, reached through an invite (`Product.invites`). */
export function mcpJoinUrl(inviteToken: string): string {
  return `${appUrl()}${product().paths.mcpJoin(inviteToken)}`;
}

export interface McpTarget {
  /** The tenant whose own URL it is, which the agent must work in; null for the shared endpoint and join addresses. */
  slug: string | null;
  /** For a join address: the invite it carries. */
  invite?: string;
}

/** Whether `token` is shaped like one of the product's invites; never, for a product without invites. */
export const isInviteToken = (token: string): boolean => product().invites?.tokenPattern.test(token) ?? false;

/**
 * Which of a deployment's MCP endpoints a resource names: the shared one (`slug: null`), a tenant's,
 * an invite's join address, or none. `baseUrl` is this deployment's unless given.
 */
export function mcpResourceTarget(resource: string, baseUrl = appUrl()): McpTarget | null {
  const { paths, invites } = product();
  if (resource === `${baseUrl}${paths.mcp()}`) return { slug: null };
  const joinPrefix = `${baseUrl}${paths.mcpJoin("")}`;
  if (invites && resource.startsWith(joinPrefix)) {
    const invite = resource.slice(joinPrefix.length);
    return isInviteToken(invite) ? { slug: null, invite } : null;
  }
  const prefix = `${baseUrl}${paths.mcp("")}`;
  if (!resource.startsWith(prefix)) return null;
  const slug = resource.slice(prefix.length);
  return TENANT_SLUG.test(slug) ? { slug } : null;
}

/** Better Auth's own limit on open client registration, per client address a minute. */
const OAUTH_REGISTER_LIMIT = 5;

/** The UI tests register many clients from one address; a deployment leaves this unset. */
export function oauthRegisterLimit(): number {
  const raised = Number(product().env("OAUTH_REGISTER_LIMIT"));
  return Number.isInteger(raised) && raised > 0 ? raised : OAUTH_REGISTER_LIMIT;
}

/**
 * Better Auth's own limit on authorize, per client address a minute, made explicit: each request may
 * fetch and store a CIMD client before anyone signs in.
 */
const OAUTH_AUTHORIZE_LIMIT = 30;

/** The UI tests authorize many clients from one address; a deployment leaves this unset. */
export function oauthAuthorizeLimit(): number {
  const raised = Number(product().env("OAUTH_AUTHORIZE_LIMIT"));
  return Number.isInteger(raised) && raised > 0 ? raised : OAUTH_AUTHORIZE_LIMIT;
}

/** Every origin a browser may legitimately use to reach this deployment. */
export function trustedOrigins(): string[] {
  const hosts = [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ].filter((host): host is string => Boolean(host));
  return [appUrl(), ...hosts.map((host) => `https://${host}`)];
}

/** Emails with read-only access to every tenant (the operator view of status per customer). */
export function platformAdminEmails(): Set<string> {
  return new Set(
    (product().env("PLATFORM_ADMINS") ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export function oauthProviders(): { github?: OAuthCredentials; google?: OAuthCredentials } {
  const pick = (id?: string, secret?: string) =>
    id && secret ? { clientId: id, clientSecret: secret } : undefined;
  return {
    github: pick(process.env.GITHUB_CLIENT_ID, process.env.GITHUB_CLIENT_SECRET),
    google: pick(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET),
  };
}

/**
 * Where document bytes live. A Vercel Blob store (private access) when its read-write token is set,
 * the database otherwise: local development, tests, and a deployment without a store connected.
 */
export function blobStoreConfig(): { driver: "vercel-blob"; token: string } | { driver: "database" } {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (product().env("BLOB_DRIVER") !== "database" && token) return { driver: "vercel-blob", token };
  return { driver: "database" };
}

/**
 * How the product sends email (digests, notices), through Resend's HTTP API: on when both the key and
 * the From address are set, off otherwise, and then the digest is read in the app only.
 */
export function emailConfig(): { apiKey: string; from: string } | null {
  const apiKey = process.env.RESEND_API_KEY;
  const from = product().env("EMAIL_FROM");
  return apiKey && from ? { apiKey, from } : null;
}
