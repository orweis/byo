import { and, asc, eq, getTableColumns, inArray, is, isNull, like, ne, sql } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import type { z } from "zod";

import type { Db } from "../db/client";
import { toMemberRole } from "../lib/permissions";
import { confirmsTenant, isRecentSignIn, RECENT_SIGN_IN_MINUTES } from "../lib/tenant-deletion";
import { product } from "../product";
import { withinRateLimit } from "../rate-limit";
import {
  agents,
  documentBlobs,
  events,
  invitation,
  member,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  organization,
  realtimeStreams,
  session,
  tenantDeletions,
  user,
  verification,
  watches,
  webhookDeliveries,
  webhooks,
} from "../schema";
import { blobStore, tenantKeyPrefix, type BlobStore } from "../storage/blobs";
import { inTenant, inTransaction, onCommit, type Ctx, type Tenant } from "./context";
import { forbidden, invalid, notFound } from "./errors";
import { assertCan } from "./policy";
import { DeleteTenantInput, Empty } from "./schemas";
import { parseInput, service, type ServiceFn } from "./service";

/** A table that holds tenants' rows, by the column that names the tenant. */
export interface TenantTable {
  table: PgTable;
  column: PgColumn;
}

const byTenant = <T extends PgTable & { tenantId: PgColumn }>(table: T): TenantTable => ({ table, column: table.tenantId });

/**
 * The framework's own tenant tables, around the product's: what refers to a row goes before the row.
 * Most would also go by cascade from `organization`, but the deletion names each one rather than
 * lean on the foreign keys.
 */
const BEFORE_PRODUCT: readonly TenantTable[] = [webhookDeliveries, webhooks, watches, realtimeStreams].map(byTenant);
const AFTER_PRODUCT: readonly TenantTable[] = [
  ...[documentBlobs, events, agents].map(byTenant),
  { table: invitation, column: invitation.organizationId },
  { table: member, column: member.organizationId },
];

/**
 * Better Auth's OAuth rows that belong to one of the tenant's agents: their `reference_id` is the
 * agent's id. Deleted by agent id, with the authorization codes still waiting in `verification`.
 */
const AGENT_KEYED_TABLES = [oauthAccessToken, oauthRefreshToken, oauthConsent] as const;

/**
 * Tables of a schema with a `tenant_id` or `organization_id` column that a deletion neither empties
 * nor keeps on purpose. A product's test asserts this is empty, so a new tenant table cannot be
 * forgotten: `expect(unclassifiedTenantTables(schema, { tables, kept })).toEqual([])`.
 */
export function unclassifiedTenantTables(schema: Record<string, unknown>, { tables, kept = [] }: { tables: readonly TenantTable[]; kept?: readonly PgTable[] }): string[] {
  const known = new Set<unknown>([...BEFORE_PRODUCT, ...tables, ...AFTER_PRODUCT].map((entry) => entry.table));
  for (const table of [tenantDeletions, ...kept]) known.add(table);
  return Object.entries(schema)
    .filter(([, table]) => is(table, PgTable) && !known.has(table) && Object.values(getTableColumns(table)).some((column) => column.name === "tenant_id" || column.name === "organization_id"))
    .map(([name]) => name);
}

/**
 * Checks a person's sign-in factors again, server-side. Built from Better Auth's own context in
 * production (`reauthWith` in `server/auth/reauth.ts`); a wrong answer counts toward a lockout.
 */
export interface Reauth {
  /** What this person signs in with: whether they have a password, and whether two-factor is on. */
  factors(userId: string): Promise<{ password: boolean; twoFactor: boolean }>;
  /** Whether this is their password. Throws a forbidden error while too many wrong ones lock it. */
  verifyPassword(userId: string, password: string): Promise<boolean>;
  /**
   * Whether this is a two-factor code of theirs: the authenticator's current code (each accepted once),
   * or one of their backup codes (used up). Throws while two-factor is locked.
   */
  verifySecondFactor(userId: string, code: string): Promise<boolean>;
}

/** Delete attempts one client address may make in a window, whoever is signed in: the brake on guessing across accounts. */
export const DELETE_ATTEMPTS_PER_ADDRESS = { window: 10 * 60, max: 10 };

/** What only the adapter knows, never the form: how to check the person's factors, and their session. */
export interface DeletionProof {
  /** `reauthWith(auth, db, { headers })`. */
  reauth: Reauth;
  /**
   * When the person last signed in, as the session records it (`session.signedInAt`, never the
   * session's own creation): the proof for people without a password. Null when unknown.
   */
  signedInAt: Date | null;
  /** The request's client address (`clientAddressOf`), for `DELETE_ATTEMPTS_PER_ADDRESS`. */
  clientAddress?: string;
  now?: Date;
}

export interface DeletedTenant extends Tenant {
  counts: Record<string, number>;
}

export interface TenantDeletionOptions {
  /** The action that lets an actor delete the tenant ("workspace:delete"): give it to `owner` alone. */
  action: string;
  /** The product's own tenant tables, what refers to a row before the row. The framework adds its own. */
  tables: readonly TenantTable[];
  /** What the tenant holds, for the page that offers the deletion and for the record of it. */
  counts?: (ctx: Ctx) => Promise<Record<string, number>>;
  /** After the deletion commits: email the other members, say. It can fail without undoing anything. */
  onDeleted?: (deleted: DeletedTenant, others: readonly { name: string; email: string }[]) => Promise<void> | void;
}

export interface TenantDeletion {
  /** What deleting the tenant would delete, for its owner. */
  inventory: ServiceFn<typeof Empty, Record<string, number>>;
  /** Deletes the tenant and everything in it, for good. */
  deleteTenant: ((ctx: Ctx, input: z.input<typeof DeleteTenantInput>, proof: DeletionProof) => Promise<DeletedTenant>) & { readonly schema: typeof DeleteTenantInput };
}

/** Each proof the person's account asks for, in turn; every refusal says what to fix and nothing else. */
async function assertReauthenticated(ctx: Ctx, input: z.output<typeof DeleteTenantInput>, proof: DeletionProof): Promise<void> {
  if (!confirmsTenant(input.confirm, ctx.tenant)) throw invalid(`Type the ${product().tenantNoun}'s name, ${ctx.tenant.name}, exactly to confirm.`);
  const { password, twoFactor } = await proof.reauth.factors(ctx.actor.id);
  if (password) {
    if (!input.password) throw invalid("Enter your password to confirm it is you.");
    if (!(await proof.reauth.verifyPassword(ctx.actor.id, input.password))) throw forbidden("That password is not right.");
  } else if (!proof.signedInAt || !isRecentSignIn(proof.signedInAt, proof.now ?? new Date())) {
    throw forbidden(`Sign out and sign in again to confirm it is you, then delete within ${RECENT_SIGN_IN_MINUTES} minutes.`);
  }
  if (twoFactor) {
    if (!input.code) throw invalid("Enter the 6-digit code from your authenticator app, or a backup code.");
    if (!(await proof.reauth.verifySecondFactor(ctx.actor.id, input.code))) {
      throw forbidden("That code is not right. Codes change every 30 seconds, and each works once.");
    }
  }
}

/** Better Auth's authorization codes still waiting for one of these agents (rows of `verification` whose JSON names it). */
function pendingCodesFor(agentIds: readonly string[]) {
  return inArray(sql`(case when ${verification.value} like '{"type":"authorization_code"%' then ${verification.value}::jsonb ->> 'referenceId' end)`, [...agentIds]);
}

/**
 * Deleting a tenant, for a product's tables. Only its owner, a person, with the tenant's name typed
 * and their sign-in proven again (`assertReauthenticated`). In one transaction: the deletion is
 * recorded (`tenantDeletions`), its agents' OAuth tokens, consents and pending codes go, so their
 * tokens stop at once; sessions that had it active forget it; then every tenant table is emptied of
 * it, and the organization row last. After commit, its files leave the blob store, when that is
 * outside the database (`clearPendingTenantBlobs` retries what fails).
 */
export function createTenantDeletion({ action, tables, counts: count = async () => ({}), onDeleted }: TenantDeletionOptions): TenantDeletion {
  const deleteTenant = async (ctx: Ctx, rawInput: z.input<typeof DeleteTenantInput>, proof: DeletionProof): Promise<DeletedTenant> => {
    const input = parseInput(DeleteTenantInput, rawInput);
    const noun = product().tenantNoun;
    assertCan(ctx, action);
    // Whatever the matrix says: no agent, and no role but the owner's (checked again under the lock).
    if (ctx.actor.type !== "user") throw forbidden(`Only the ${noun}'s owner can delete it, in the app.`);
    if (proof.clientAddress && !(await withinRateLimit(ctx.db, `tenant-delete:${proof.clientAddress}`, DELETE_ATTEMPTS_PER_ADDRESS))) {
      throw forbidden(`Too many attempts to delete a ${noun} from here. Try again in a few minutes.`);
    }
    await assertReauthenticated(ctx, input, proof);

    return inTransaction(ctx, async (tx) => {
      const [tenant] = await tx.db
        .select({ id: organization.id, name: organization.name, slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, tx.tenant.id))
        .for("update");
      if (!tenant) throw notFound(noun, tx.tenant.slug);
      // Roles can change between the page and the click: read the membership again, under the lock.
      const [membership] = await tx.db
        .select({ email: user.email, role: member.role })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, tenant.id), eq(member.userId, tx.actor.id)))
        .for("update", { of: member });
      if (!membership || toMemberRole(membership.role) !== "owner") throw forbidden(`Only the ${noun}'s owner can delete it.`);

      const counts = await count(tx);
      const others = await tx.db
        .select({ email: user.email, name: user.name })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, tenant.id), ne(member.userId, tx.actor.id)));
      const inDatabase = blobStore(tx).driver === "database";
      const [record] = await tx.db
        .insert(tenantDeletions)
        .values({
          tenantId: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          deletedByUserId: tx.actor.id,
          deletedByEmail: membership.email,
          deletedByName: tx.actor.name,
          counts,
          // In the database, the bytes go with the rows below.
          blobsClearedAt: inDatabase ? new Date() : null,
        })
        .returning({ id: tenantDeletions.id });

      // Agents' credentials outside the tenant tables: refresh and access tokens, consents, and
      // codes not redeemed yet. Access tokens stop anyway, since the MCP endpoint reads the agent's row.
      const agentIds = (await tx.db.select({ id: agents.id }).from(agents).where(inTenant(tx, agents))).map((row) => row.id);
      if (agentIds.length) {
        for (const table of AGENT_KEYED_TABLES) await tx.db.delete(table).where(inArray(table.referenceId, agentIds));
        await tx.db.delete(verification).where(pendingCodesFor(agentIds));
      }
      // The tenant's own MCP URL, registered as a resource the first time a client asked for it.
      await tx.db.delete(oauthResource).where(like(oauthResource.identifier, `%${product().paths.mcp(tenant.slug)}`));
      // Members' sessions stay signed in; they just no longer have it open.
      await tx.db.update(session).set({ activeOrganizationId: null }).where(eq(session.activeOrganizationId, tenant.id));

      for (const { table, column } of [...BEFORE_PRODUCT, ...tables, ...AFTER_PRODUCT]) await tx.db.delete(table).where(eq(column, tenant.id));
      await tx.db.delete(organization).where(eq(organization.id, tenant.id));

      const deleted: DeletedTenant = { ...tenant, counts };
      if (!inDatabase) onCommit(tx, (db) => void clearTenantBlobs(db, tenant.id, record!.id));
      if (onDeleted) {
        onCommit(tx, () => void Promise.resolve().then(() => onDeleted(deleted, others)).catch((error: unknown) => console.error("A tenant was deleted, but its listener failed", error)));
      }
      return deleted;
    });
  };
  return {
    inventory: service(Empty, async (ctx) => {
      assertCan(ctx, action);
      return count(ctx);
    }),
    deleteTenant: Object.assign(deleteTenant, { schema: DeleteTenantInput }),
  };
}

/** Which store a deleted tenant's files are in; tests hand in a fake. */
export type BlobStoreFor = (db: Db, tenantId: string) => BlobStore;
const defaultStoreFor: BlobStoreFor = (db, tenantId) => blobStore({ db, tenant: { id: tenantId } });

/**
 * Deletes a deleted tenant's files from the blob store and notes it done. Every try is noted
 * (`blobs_attempted_at`), so the retry takes the longest-waiting first; on failure it stays for it.
 */
export async function clearTenantBlobs(db: Db, tenantId: string, deletionId: number, storeFor: BlobStoreFor = defaultStoreFor): Promise<boolean> {
  try {
    await db.update(tenantDeletions).set({ blobsAttemptedAt: new Date() }).where(eq(tenantDeletions.id, deletionId));
    await storeFor(db, tenantId).deletePrefix(tenantKeyPrefix(tenantId));
    await db.update(tenantDeletions).set({ blobsClearedAt: new Date() }).where(eq(tenantDeletions.id, deletionId));
    return true;
  } catch (error) {
    console.error(`Could not delete the files of deleted tenant ${tenantId}; the next sweep retries.`, error);
    return false;
  }
}

/**
 * For a cron: retries the files of deleted tenants that the deletion could not clear, the least
 * recently tried first, so one that keeps failing cannot hold back the ones after it.
 */
export async function clearPendingTenantBlobs(db: Db, { limit = 5, storeFor = defaultStoreFor }: { limit?: number; storeFor?: BlobStoreFor } = {}): Promise<number> {
  const pending = await db
    .select({ id: tenantDeletions.id, tenantId: tenantDeletions.tenantId })
    .from(tenantDeletions)
    .where(isNull(tenantDeletions.blobsClearedAt))
    .orderBy(sql`${tenantDeletions.blobsAttemptedAt} asc nulls first`, asc(tenantDeletions.id))
    .limit(limit);
  let cleared = 0;
  for (const row of pending) if (await clearTenantBlobs(db, row.tenantId, row.id, storeFor)) cleared += 1;
  return cleared;
}
