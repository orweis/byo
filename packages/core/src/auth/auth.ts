import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { cimd, isCimdClientIdUrlCandidate } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";

import { appUrl, isInviteToken, mcpJoinUrl, mcpResourceTarget, mcpResourceUrl, oauthAuthorizeLimit, oauthProviders, oauthRegisterLimit, trustedOrigins } from "../config";
import type { Db } from "../db/client";
import { CORE_LIMITS, TENANT_SLUG_PATTERN } from "../lib/limits";
import { product } from "../product";
import * as authSchema from "../schema/auth";
import { oauthResource } from "../schema/auth";
import { resolveOAuthAgent } from "../domain/agents";
import { findTenantBySlug } from "../domain/tenants";
import { pruneUnusedClients } from "./clients";
import { signedInAtField, stampSignIn } from "./signed-in-at";
import { providerSignInChallenge, type ProviderCallbackContext, TRUST_DEVICE_SECONDS, TWO_FACTOR_CHALLENGE_SECONDS } from "./two-factor";

const SEVEN_DAYS_IN_SECONDS = 60 * 60 * 24 * 7;
const ONE_HOUR_IN_SECONDS = 60 * 60;
/** Longer than the longest lifetime a person can grant: the agents row decides when access ends, not this. */
const REFRESH_TOKEN_SECONDS = 366 * 24 * 60 * 60;
/**
 * A client that retries a refresh gets the same answer for this long. At 0, replaying a rotated token
 * ends the whole client-and-user family, which on a shared CIMD client takes other agents with it.
 * The stored answer skips the claims check, so the row check at /mcp is what stops a revoked agent.
 */
const REFRESH_REUSE_SECONDS = 30;

function socialProviders() {
  const { github, google } = oauthProviders();
  return {
    ...(github ? { github } : {}),
    ...(google ? { google } : {}),
  };
}

/** The `resource` values of an authorize request, which may repeat. */
function requestedResources(params: unknown): string[] {
  const value = (params as { resource?: unknown } | undefined)?.resource;
  return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string");
}

const TENANT_SLUG = new RegExp(`^${TENANT_SLUG_PATTERN}$`);

/**
 * The provider only grants resources it has a row for. A tenant's URL gets one the first time a
 * client asks for it, and only if the tenant exists; an invite's join address only while the invite
 * is open. Anything else is left for it to refuse.
 */
async function registerTenantResources(database: Db, baseUrl: string, resources: string[]): Promise<void> {
  for (const resource of resources) {
    const target = mcpResourceTarget(resource, baseUrl);
    let name: string;
    if (target?.slug) {
      if (!(await findTenantBySlug(database, target.slug))) continue;
      name = `${product().name} MCP (${target.slug})`;
    } else if (target?.invite) {
      if (!(await product().invites!.isOpen(database, target.invite))) continue;
      name = `${product().name} MCP (invite)`;
    } else continue;
    await database
      .insert(oauthResource)
      .values({ id: randomUUID(), identifier: resource, name, createdAt: new Date(), updatedAt: new Date() })
      .onConflictDoNothing({ target: oauthResource.identifier });
  }
}

/** The agent the dialog's action just approved, for the consent call it wraps. Nothing else sets it. */
const approvedAgent = new AsyncLocalStorage<string>();

export const withApprovedAgent = <T>(agentId: string, run: () => Promise<T>): Promise<T> => approvedAgent.run(agentId, run);

/** What a product adds to the framework's sign-in. Everything else about it is fixed, so every product is held to the same rules. */
export interface AuthOptions {
  /** More Better Auth plugins (a native app's handoff, say), placed before the cookie plugin, which must be last. */
  plugins?: readonly BetterAuthPlugin[];
  /** After a password reset, which has already ended every session of theirs: drop what outlives sessions (notification devices). */
  onPasswordReset?: (userId: string) => Promise<void>;
  /** After a way of signing in is added to a person, committed. Their first is a sign-up. */
  onAccountCreated?: (account: { id: string; userId: string; providerId: string }) => Promise<void> | void;
  /** On a GitHub or Google callback that made a session, before any two-factor challenge. */
  onProviderSignIn?: (ctx: ProviderCallbackContext) => Promise<void> | void;
  /** After a person creates a tenant; it and its owner are committed. */
  onTenantCreated?: (tenant: { id: string; slug: string; name: string }, userId: string) => Promise<void> | void;
}

/** Runs a product's listener after the fact: it can never turn a finished sign-in or creation into an error. */
async function notify(what: string, run: () => Promise<void> | void | undefined): Promise<void> {
  try {
    await run();
  } catch (error) {
    console.error(`${what} listener failed`, error);
  }
}

export function createAuth(database: Db, baseUrl: string, options: AuthOptions = {}) {
  return betterAuth({
    appName: product().name,
    baseURL: baseUrl,
    trustedOrigins: [...new Set([baseUrl, ...trustedOrigins()])],
    database: drizzleAdapter(database, { provider: "pg", schema: authSchema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: CORE_LIMITS.passwordMin,
      maxPasswordLength: CORE_LIMITS.passwordMax,
      autoSignIn: true,
      // A reset is what someone does when they think they lost the account: every session ends.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        await options.onPasswordReset?.(user.id);
      },
    },
    socialProviders: socialProviders(),
    databaseHooks: {
      account: { create: { after: (created) => notify("Account created", () => options.onAccountCreated?.(created)) } },
      // When the person last proved who they are; a session made from another keeps its parent's (signed-in-at.ts).
      session: { create: { before: stampSignIn } },
    },
    session: { additionalFields: signedInAtField },
    account: {
      // People connect GitHub or Google from their account page while signed in, so the provider's
      // address may differ from their own; the provider must still have verified it.
      accountLinking: { enabled: true, allowDifferentEmails: true },
    },
    // Serverless instances do not share memory, so limits are counted in Postgres.
    rateLimit: { storage: "database" },
    // Consent happens only through the dialog's action, and auth.api still reaches these. /token would hand out session JWTs.
    disabledPaths: ["/oauth2/consent", "/oauth2/create-client", "/token"],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/oauth2/authorize") {
          // A URL client_id is a CIMD client, which authorize fetches and stores: a moment to clear out unused ones.
          const clientId = ((ctx.query ?? ctx.body) as { client_id?: unknown } | undefined)?.client_id;
          if (typeof clientId === "string" && isCimdClientIdUrlCandidate(clientId)) await pruneUnusedClients(database);
          await registerTenantResources(database, baseUrl, requestedResources(ctx.query ?? ctx.body));
          return;
        }
        if (ctx.path !== "/oauth2/register") return;
        await pruneUnusedClients(database);
        // Open registration is for public clients: the provider would hand anyone who asks a client secret.
        // One that names no method is registered as public, which RFC 7591 3.2.1 allows and the response states.
        const body = (ctx.body ?? {}) as { token_endpoint_auth_method?: unknown };
        if (body.token_endpoint_auth_method === undefined) return { context: { body: { ...body, token_endpoint_auth_method: "none" } } };
        if (body.token_endpoint_auth_method !== "none") {
          throw new APIError("BAD_REQUEST", { error: "invalid_client_metadata", error_description: `${product().name} registers public clients only. Register with token_endpoint_auth_method "none".` });
        }
      }),
      after: providerSignInChallenge(baseUrl, options.onProviderSignIn),
    },
    plugins: [
      // Organizations are the product's tenants. Invitations are shared as links,
      // so no email delivery is configured.
      organization({
        creatorRole: "owner",
        invitationExpiresIn: SEVEN_DAYS_IN_SECONDS,
        // Deleting a tenant is the framework's own service (`createTenantDeletion`): the owner
        // re-authenticates, and it clears what the plugin does not know about (agents' tokens, files).
        disableOrganizationDeletion: true,
        organizationHooks: {
          // The plugin writes the tenant and its owner without a transaction, so both are durable here.
          afterCreateOrganization: ({ organization: created, user }) =>
            notify("Tenant created", () => options.onTenantCreated?.({ id: created.id, slug: created.slug, name: created.name }, user.id)),
        },
      }),
      jwt({ disableSettingJwtHeader: true }),
      // An authenticator app with backup codes. Passwordless people (GitHub or Google only) may turn
      // it on too; `challengeProviderSignIn` asks for it after a provider sign-in.
      twoFactor({ issuer: product().name, allowPasswordless: true, twoFactorCookieMaxAge: TWO_FACTOR_CHALLENGE_SECONDS, trustDeviceMaxAge: TRUST_DEVICE_SECONDS }),
      mcp({
        loginPage: product().paths.signIn,
        consentPage: product().paths.approve,
        resource: `${baseUrl}${product().paths.mcp()}`,
        scopes: [`${product().id}:read`, `${product().id}:write`, `${product().id}:admin`, "offline_access"],
        grantTypes: ["authorization_code", "refresh_token"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // The default, "web", refuses a loopback redirect from a client that omits application_type.
        clientRegistrationDefaultApplicationType: "infer",
        accessTokenExpiresIn: ONE_HOUR_IN_SECONDS,
        refreshTokenExpiresIn: REFRESH_TOKEN_SECONDS,
        refreshTokenReuseInterval: REFRESH_REUSE_SECONDS,
        // A DPoP-bound token carries a `cnf` that the bearer check can't honour, so refuse the proof up front.
        dpop: { signingAlgorithms: [] },
        rateLimit: { register: { window: 60, max: oauthRegisterLimit() }, authorize: { window: 60, max: oauthAuthorizeLimit() } },
        postLogin: {
          page: product().paths.approve,
          shouldRedirect: () => false,
          consentReferenceId: () => approvedAgent.getStore(),
        },
        // A tenant's URL is a resource of its own, and any client may ask for it; the dialog and this check keep it honest.
        enforcePerClientResources: false,
        customAccessTokenClaims: async ({ referenceId, resources }) => {
          const principal = referenceId ? await resolveOAuthAgent(database, referenceId) : null;
          if (!principal) throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "This agent no longer has access." });
          // Backstop for the dialog: a token for a tenant's URL only ever names an agent of that tenant.
          for (const resource of resources ?? []) {
            const target = mcpResourceTarget(resource, baseUrl);
            if (!target || (target.slug !== null && target.slug !== principal.tenant.slug)) {
              throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: `This agent works in another ${product().tenantNoun} than the address it was approved for.` });
            }
          }
          return { agent_id: principal.agent.id };
        },
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
      // `never` keeps the types of the plugins above: a product's own endpoints are its to type.
      ...((options.plugins ?? []) as readonly never[]),
      // Must be last: lets server actions set auth cookies.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];

/**
 * The deployment's auth instance, built on first use: the provider seeds its resource row when
 * constructed, and `next build` evaluates the app's modules in several workers with no database to
 * open. Pass the product's `lazyDb`.
 */
export function lazyAuth(database: Db, baseUrl: () => string = appUrl, options: AuthOptions = {}): Auth {
  let instance: Auth | undefined;
  const get = () => (instance ??= createAuth(database, baseUrl(), options));
  return new Proxy({} as Auth, {
    get: (_target, property) => Reflect.get(get(), property) as unknown,
    has: (_target, property) => Reflect.has(get(), property),
  });
}

/**
 * Registration refuses client secrets, so don't advertise them. `private_key_jwt` stays: a CIMD client
 * authenticates with the keys its metadata document publishes.
 */
const TOKEN_ENDPOINT_AUTH_METHODS = ["none", "private_key_jwt"];

/** RFC 8414 metadata for `/.well-known/oauth-authorization-server/api/auth`, trimmed to what the server accepts. */
export function authServerMetadataRoute(provider: Auth): (request: Request) => Promise<Response> {
  const metadata = oauthProviderAuthServerMetadata(provider);
  return async (request) => {
    const response = await metadata(request);
    const body = (await response.json()) as Record<string, unknown>;
    return new Response(JSON.stringify({ ...body, token_endpoint_auth_methods_supported: TOKEN_ENDPOINT_AUTH_METHODS }), { status: response.status, headers: response.headers });
  };
}

/**
 * `/api/auth/*`. The provider also answers the metadata under its own base path, before any hook
 * runs, so that one request goes through the same trimming as the RFC 8414 route.
 */
export function authRouteHandler(provider: Auth): (request: Request) => Promise<Response> {
  const metadata = authServerMetadataRoute(provider);
  return async (request) => {
    const { pathname } = new URL(request.url);
    const { baseURL } = await provider.$context;
    if (request.method === "GET" && pathname === `${new URL(baseURL).pathname}/.well-known/oauth-authorization-server`) return metadata(request);
    return provider.handler(request);
  };
}

/**
 * RFC 9728 metadata for a tenant's own MCP URL: the shared endpoint's, naming that URL as the
 * resource, which clients such as VS Code require to match the address they were given exactly.
 */
export function tenantResourceMetadata(provider: Auth, getDatabase: () => Db): (request: Request, slug: string) => Promise<Response> {
  return async (_request, slug) => {
    if (!TENANT_SLUG.test(slug) || !(await findTenantBySlug(getDatabase(), slug))) return new Response("Not found", { status: 404 });
    const shared = await provider.handler(new Request(`${appUrl()}/.well-known/oauth-protected-resource${product().paths.mcp()}`));
    if (!shared.ok) return shared;
    const body = (await shared.json()) as Record<string, unknown>;
    return new Response(JSON.stringify({ ...body, resource: mcpResourceUrl(slug) }), { status: 200, headers: shared.headers });
  };
}

/**
 * RFC 9728 metadata for an invite's join address: the shared endpoint's, naming that address as the
 * resource. Served for any well-formed token, open or not: a client that joined keeps the address as
 * its server and reads this again whenever it signs in anew, long after the invite was used.
 */
export function joinResourceMetadata(provider: Auth): (request: Request, token: string) => Promise<Response> {
  return async (_request, token) => {
    if (!isInviteToken(token)) return new Response("Not found", { status: 404 });
    const shared = await provider.handler(new Request(`${appUrl()}/.well-known/oauth-protected-resource${product().paths.mcp()}`));
    if (!shared.ok) return shared;
    const body = (await shared.json()) as Record<string, unknown>;
    // The address is a secret until the invite is used: never cached, never sent on as a referrer.
    return new Response(JSON.stringify({ ...body, resource: mcpJoinUrl(token) }), { status: 200, headers: { ...Object.fromEntries(shared.headers), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  };
}

export interface ConsentDecision {
  /** The agent `approveAgent` made or renewed, or null when the person declined. */
  agentId: string | null;
  /** The signed query the provider sent to the dialog. */
  oauthQuery: string;
  /** Narrows what the token's `scope` says. The agents row, not this, decides what the agent may do. */
  scope?: string;
}

/**
 * Tells the provider what the person chose in the dialog, as that person. Returns where to send the
 * browser: the client's callback, with a code or with `error=access_denied`. Approve the agent first,
 * so the code is bound to a row that already exists.
 */
export async function completeConsent(provider: Auth, requestHeaders: Headers, { agentId, oauthQuery, scope }: ConsentDecision): Promise<{ url: string }> {
  const headers = new Headers(requestHeaders);
  // Without this the provider throws its redirect rather than returning it.
  headers.set("accept", "application/json");
  const { baseURL } = await provider.$context;
  const consent = () =>
    provider.api.oauth2Consent({
      body: { accept: agentId !== null, oauth_query: oauthQuery, ...(scope !== undefined && { scope }) },
      headers,
      request: new Request(`${baseURL}/oauth2/consent`, { method: "POST", headers }),
      asResponse: false,
    });
  return agentId === null ? consent() : withApprovedAgent(agentId, consent);
}
