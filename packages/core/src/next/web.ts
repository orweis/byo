import { isAPIError } from "better-auth/api";
import { getSessionCookie } from "better-auth/cookies";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { z } from "zod";

import type { Auth, Session } from "../auth/auth";
import { appUrl, platformAdminEmails } from "../config";
import type { Db } from "../db/client";
import { personContext as accountContext, type Ctx, type Tenant } from "../domain/context";
import { isDomainError } from "../domain/errors";
import { recordEvent } from "../domain/events";
import { assertCan } from "../domain/policy";
import { CreateTenantInput } from "../domain/schemas";
import { parseInput, service, type PersonServiceFn, type ServiceFn } from "../domain/service";
import { findTenantBySlug, listAllTenants, listMemberships, userContext, type Membership } from "../domain/tenants";
import type { ActionState } from "../lib/action-state";
import { isTenantSlug, lastTenantCookieName } from "../lib/last-tenant";
import { INVITABLE_ROLES, toMemberRole, type MemberRole } from "../lib/permissions";
import { product } from "../product";
import { formToInput } from "./forms";

/**
 * The web adapter: sessions, tenant resolution, server actions and membership operations for a
 * Next.js App Router app. Build it once in the app (`src/server/web.ts`) with the product's auth
 * instance and database, and import what pages and actions need from there.
 */

export type SessionUser = Session["user"];

export interface Viewer {
  user: SessionUser;
  /** Tenants the user belongs to. */
  memberships: Membership[];
  platformAdmin: boolean;
}

export interface TenantAccess {
  ctx: Ctx;
  viewer: Viewer;
  membership: Membership;
}

/** A user-facing message for expected failures; anything else propagates to the error boundary. */
export function expectedErrorMessage(error: unknown): string | null {
  if (isDomainError(error)) return error.message;
  if (isAPIError(error)) return error.body?.message ?? error.message;
  return null;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; state: ActionState };

/** Runs `fn`, turning expected failures into a form error state; anything else (including redirects) is rethrown. */
export async function attempt<T>(fn: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    const message = expectedErrorMessage(error);
    if (message === null) throw error;
    return { ok: false, state: { status: "error", message, ...(isDomainError(error) && { code: error.code }), at: Date.now() } };
  }
}

/** Renders the 404 page when a service reports the entity is missing (or in another tenant). */
export async function orNotFound<T>(load: Promise<T>): Promise<T> {
  try {
    return await load;
  } catch (error) {
    if (isDomainError(error) && error.code === "not_found") notFound();
    throw error;
  }
}

/** An absolute URL on the origin the viewer is using, so copied links work on previews too. */
export async function absoluteUrl(path: string): Promise<string> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol = requestHeaders.get("x-forwarded-proto") ?? (host?.startsWith("localhost") ? "http" : "https");
  return new URL(path, host ? `${protocol}://${host}` : appUrl()).toString();
}

export interface TenantActionOptions<O> {
  success?: string | ((output: O) => string);
  /** Values handed back to the form, e.g. a token that is shown exactly once. */
  data?: (output: O) => Record<string, unknown>;
  redirectTo?: (output: O, ctx: Ctx) => string;
}

export const InviteMemberInput = z.object({ email: z.email().trim().toLowerCase(), role: z.enum(INVITABLE_ROLES).default("member") });
export const InvitationRefInput = z.object({ invitationId: z.string().trim().min(1) });
export const MemberRefInput = z.object({ memberId: z.string().trim().min(1) });

export interface WebRuntimeOptions {
  auth: Auth;
  getDb: () => Db;
  /** The form field that carries the tenant's slug in server actions. Default "workspace". */
  tenantField?: string;
  /**
   * Decides whether a platform admin may open a tenant they do not belong to; without it, any may, to
   * read. Throw, redirect or call `notFound()` to refuse (an admin without two-factor, say), and
   * record the visit here if the product keeps an audit trail.
   */
  onPlatformAccess?: (viewer: Viewer, tenant: Tenant) => Promise<void> | void;
}

export function createWebRuntime({ auth, getDb, tenantField = "workspace", onPlatformAccess }: WebRuntimeOptions) {
  const getSession = cache(async () => {
    // In this order: prerendering stops at headers(), and reading auth.api first would build the provider, which opens the database.
    const requestHeaders = await headers();
    return auth.api.getSession({ headers: requestHeaders });
  });

  /**
   * Whether the visitor carries a session cookie, read without touching the database. For public
   * pages (landing, docs, blog), which must render while the database is down: they only choose
   * between "Open the app" and "Get started", and the app checks the session itself.
   */
  async function hasSessionCookie(): Promise<boolean> {
    return Boolean(getSessionCookie(await headers()));
  }

  /** The session, or null when there is none or the database cannot be reached to check it (sign-in pages). */
  async function getSessionIfReachable(): Promise<Awaited<ReturnType<typeof getSession>>> {
    try {
      return await getSession();
    } catch (error) {
      console.error("Could not read the session", error);
      return null;
    }
  }

  async function requireUser(): Promise<SessionUser> {
    const session = await getSession();
    if (!session) redirect(product().paths.signIn);
    return session.user;
  }

  /** Operators listed in `<ENV_PREFIX>_PLATFORM_ADMINS`. Only a verified address counts: anyone can register an unverified one. */
  function isPlatformAdmin(user: SessionUser): boolean {
    return user.emailVerified && platformAdminEmails().has(user.email.toLowerCase());
  }

  const getViewer = cache(async (): Promise<Viewer> => {
    const user = await requireUser();
    return { user, memberships: await listMemberships(getDb(), user.id), platformAdmin: isPlatformAdmin(user) };
  });

  /** The tenants this person belongs to (not a platform admin's extra view). */
  async function ownMemberships(user: SessionUser): Promise<Membership[]> {
    return listMemberships(getDb(), user.id);
  }

  /** The context a person acts in within one of their tenants, for pages that are not under its slug. */
  function personContext(membership: Membership, user: SessionUser): Ctx {
    return userContext(getDb(), membership, user);
  }

  /**
   * Where the app's way in (`paths.app`, `/w`) sends the viewer: the tenant they last opened, if they
   * can still see it, else their list of tenants. Pair with a client effect in the tenant layout that
   * writes `lastTenantCookie`.
   */
  async function lastTenantPath(): Promise<string> {
    const { id, tenantNoun, paths } = product();
    const viewer = await getViewer();
    const last = (await cookies()).get(lastTenantCookieName(id, tenantNoun))?.value;
    const found = isTenantSlug(last) ? (await visibleTenants(viewer)).find((entry) => entry.tenant.slug === last) : undefined;
    return found ? paths.tenant(found.tenant.slug) : paths.tenants;
  }

  /** The app's way-in page: `export default async () => web.openLastTenant()`. */
  async function openLastTenant(): Promise<never> {
    redirect(await lastTenantPath());
  }

  /** Everything the viewer can open: their own tenants, plus every other one (read-only) for platform admins. */
  async function visibleTenants(viewer: Viewer): Promise<Membership[]> {
    if (!viewer.platformAdmin) return viewer.memberships;
    const own = new Set(viewer.memberships.map((membership) => membership.tenant.id));
    const others = (await listAllTenants(getDb()))
      .filter((tenant) => !own.has(tenant.id))
      .map((tenant): Membership => ({ tenant, role: "platform_admin" }));
    return [...viewer.memberships, ...others];
  }

  /**
   * Resolves a tenant slug to a domain context for the signed-in user, or renders 404. Non-members
   * get the same 404 as a missing tenant, so slugs cannot be probed.
   */
  const requireTenant = cache(async (slug: string): Promise<TenantAccess> => {
    const viewer = await getViewer();
    let membership = viewer.memberships.find((candidate) => candidate.tenant.slug === slug);
    if (!membership && viewer.platformAdmin) {
      const tenant = await findTenantBySlug(getDb(), slug);
      if (tenant) {
        await onPlatformAccess?.(viewer, tenant);
        membership = { tenant, role: "platform_admin" };
      }
    }
    if (!membership) notFound();
    return { ctx: userContext(getDb(), membership, viewer.user), viewer, membership };
  });

  /**
   * Wraps a tenant-scoped domain service as a `useActionState` server action. The form posts the
   * tenant's slug; the wrapper resolves it against the session (never trusting the slug alone),
   * reads the fields the service's schema names, and refreshes every page of that tenant.
   */
  function tenantAction<S extends z.ZodObject, O>(fn: ServiceFn<S, O>, options: TenantActionOptions<O> = {}) {
    return async (_previous: ActionState, formData: FormData): Promise<ActionState> => {
      const slug = String(formData.get(tenantField) ?? "");
      const { ctx } = await requireTenant(slug);
      // The service validates its own input, so the raw form fields can go straight in.
      const result = await attempt(() => fn(ctx, formToInput(formData, fn.schema) as z.input<S>));
      if (!result.ok) return result.state;
      const output = result.value;
      revalidatePath(product().paths.tenant(slug), "layout");
      if (options.redirectTo) redirect(options.redirectTo(output, ctx));
      const message = typeof options.success === "function" ? options.success(output) : options.success;
      return { status: "success", message, data: options.data?.(output), at: Date.now() };
    };
  }

  /**
   * `tenantAction` for a service on the signed-in person's own account (`personService`): the person
   * comes from the session, the fields from the form, and `path` (the account page) is refreshed.
   */
  function personAction<S extends z.ZodObject, O>(fn: PersonServiceFn<S, O>, { path, success }: { path: string; success?: string | ((output: O) => string) }) {
    return async (_previous: ActionState, formData: FormData): Promise<ActionState> => {
      const user = await requireUser();
      const result = await attempt(() => fn(accountContext(getDb(), user), formToInput(formData, fn.schema) as z.input<S>));
      if (!result.ok) return result.state;
      revalidatePath(path);
      return { status: "success", message: typeof success === "function" ? success(result.value) : success, at: Date.now() };
    };
  }

  /*
   * Membership lives in Better Auth's organization plugin, so these call its API with the caller's
   * session. The product's policy is checked first so rules and messages match the rest of the app.
   */

  async function createTenant(input: unknown): Promise<Tenant> {
    const { name, slug } = parseInput(CreateTenantInput, input);
    const created = await auth.api.createOrganization({ body: { name, slug }, headers: await headers() });
    if (!created) throw new Error("Better Auth did not return the new organization");
    return { id: created.id, slug: created.slug, name: created.name };
  }

  const inviteMember = service(InviteMemberInput, async (ctx, { email, role }) => {
    assertCan(ctx, "member:manage");
    const invitation = await auth.api.createInvitation({ body: { email, role, organizationId: ctx.tenant.id }, headers: await headers() });
    await recordEvent(ctx, { action: "member.invited", entityType: "member", entityId: invitation.id, summary: `invited ${email} as ${role}` });
    return { id: invitation.id, email, role };
  });

  const cancelInvitation = service(InvitationRefInput, async (ctx, { invitationId }) => {
    assertCan(ctx, "member:manage");
    await auth.api.cancelInvitation({ body: { invitationId }, headers: await headers() });
    return { cancelled: invitationId };
  });

  const removeMember = service(MemberRefInput, async (ctx, { memberId }) => {
    assertCan(ctx, "member:manage");
    await auth.api.removeMember({ body: { memberIdOrEmail: memberId, organizationId: ctx.tenant.id }, headers: await headers() });
    return { removed: memberId };
  });

  /** Joins the invited tenant; Better Auth checks the invitation is pending and addressed to this user. */
  async function acceptInvitation(input: unknown): Promise<{ organizationId: string; role: MemberRole }> {
    const { invitationId } = parseInput(InvitationRefInput, input);
    const result = await auth.api.acceptInvitation({ body: { invitationId }, headers: await headers() });
    if (!result) throw new Error("Better Auth did not return the accepted invitation");
    return { organizationId: result.invitation.organizationId, role: toMemberRole(result.invitation.role) };
  }

  return {
    getSession,
    hasSessionCookie,
    getSessionIfReachable,
    requireUser,
    ownMemberships,
    personContext,
    lastTenantPath,
    openLastTenant,
    isPlatformAdmin,
    getViewer,
    visibleTenants,
    requireTenant,
    tenantAction,
    personAction,
    createTenant,
    inviteMember,
    cancelInvitation,
    removeMember,
    acceptInvitation,
  };
}

export type WebRuntime = ReturnType<typeof createWebRuntime>;
