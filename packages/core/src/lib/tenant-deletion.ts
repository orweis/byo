/**
 * Deleting a tenant (`createTenantDeletion` in `domain/tenant-deletion.ts`): the typed confirmation,
 * and how recent a sign-in must be for a person without a password. Client-safe, so the form and the
 * service read the same rules.
 */

/**
 * Someone who signs in only with GitHub or Google has no password to type again, so their sign-in
 * must be this recent instead: they sign out and in, then delete.
 */
export const RECENT_SIGN_IN_MINUTES = 15;

/** Whether a person who last signed in at `signedInAt` did so recently enough to stand in for a password. */
export function isRecentSignIn(signedInAt: Date, now: Date): boolean {
  return now.getTime() - signedInAt.getTime() <= RECENT_SIGN_IN_MINUTES * 60_000;
}

/** Whether what the owner typed names the tenant: its exact name or its exact slug. Blank never does. */
export function confirmsTenant(typed: string, tenant: { name: string; slug: string }): boolean {
  const value = typed.trim();
  return value.length > 0 && (value === tenant.name.trim() || value === tenant.slug);
}
