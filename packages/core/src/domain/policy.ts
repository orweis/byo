import { roleCan } from "../lib/permissions";
import { product } from "../product";
import type { Actor, Ctx } from "./context";
import { forbidden } from "./errors";

/**
 * Authorization is one matrix (the product's `permissions`) and one function. Services call
 * `assertCan`; nothing else checks roles. This is also the seam for moving to a policy engine
 * (Permit.io, OPA): replace `can` and every caller follows.
 */
export function can(actor: Actor, action: string): boolean {
  return roleCan(product().permissions, actor.role, action);
}

const CORE_DENIALS: Record<string, (tenant: string) => string> = {
  "agent:manage": (tenant) => `Only ${tenant} owners and admins, and agents with Admin access, can manage agents they did not connect themselves.`,
  "agent:issue_key": (tenant) => `Only ${tenant} owners and admins can issue agent keys. Connect the agent with OAuth instead.`,
  "webhook:manage": (tenant) => `Only agents (for their own webhook) and ${tenant} owners and admins can manage webhooks.`,
  "member:manage": (tenant) => `Only ${tenant} owners and admins can manage members.`,
};

export function assertCan(ctx: Ctx, action: string): void {
  if (can(ctx.actor, action)) return;
  const { denials, tenantNoun } = product();
  const message = (denials as Record<string, string> | undefined)?.[action] ?? CORE_DENIALS[action]?.(tenantNoun);
  throw forbidden(message ?? `You do not have permission to perform "${action}" in this ${tenantNoun}.`);
}

/** The product's read action: every actor that may see the tenant holds it. */
export const assertCanRead = (ctx: Ctx) => assertCan(ctx, product().readAction);
