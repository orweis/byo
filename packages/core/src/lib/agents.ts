/** Client-safe agent vocabulary: lifetimes, labels and status, shared by pages and services. */

import type { AgentAccessLevel } from "./permissions";

/** How long an agent's approval lasts, in days. There is no "never": only fixed keys do not lapse. */
export const AGENT_LIFETIME_DAYS = [1, 7, 30, 90, 365] as const;
export const DEFAULT_AGENT_LIFETIME_DAYS = 30;

/** Less than this is not worth offering: a day after a 30-day approval, "30 days" adds a day; a minute after, nothing. */
const WORTH_EXTENDING_MS = 12 * 60 * 60 * 1000;

/** The lifetimes, counted from now, that would give an agent noticeably more time than it has. Empty for a key, which has no end. */
export function longerLifetimes(accessExpiresAt: Date | null, now = Date.now()): (typeof AGENT_LIFETIME_DAYS)[number][] {
  if (!accessExpiresAt) return [];
  return AGENT_LIFETIME_DAYS.filter((days) => now + days * 24 * 60 * 60 * 1000 - accessExpiresAt.getTime() >= WORTH_EXTENDING_MS);
}

/** What the approval dialog calls a lifetime. */
export function lifetimeLabel(days: number): string {
  if (days === 365) return "1 year";
  return days === 1 ? "1 day" : `${days} days`;
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";
export interface EnumMeta {
  label: string;
  tone: Tone;
}

export const ACCESS_LEVEL_META: Record<AgentAccessLevel, EnumMeta> = {
  read: { label: "Read", tone: "neutral" },
  write: { label: "Write", tone: "info" },
  admin: { label: "Admin", tone: "warning" },
};

/** Matches the window the tenant stats use for "active agents". */
const ACTIVE_AGENT_WINDOW_MS = 24 * 60 * 60 * 1000;

export type AgentStatus = "active" | "idle" | "expired" | "approver_left" | "revoked";

export const AGENT_STATUS_META: Record<AgentStatus, EnumMeta> = {
  active: { label: "Active", tone: "success" },
  idle: { label: "Idle", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
  approver_left: { label: "Approver left", tone: "warning" },
  revoked: { label: "Revoked", tone: "danger" },
};

/**
 * Where an agent stands, for people. Pass `live` from the server's standing, so this never
 * second-guesses what a request would be told.
 */
export function agentStatus(
  agent: { revokedAt: Date | null; lastSeenAt: Date | null; accessExpiresAt: Date | null; live?: boolean },
  now = Date.now(),
): AgentStatus {
  if (agent.revokedAt) return "revoked";
  if (agent.accessExpiresAt && agent.accessExpiresAt.getTime() <= now) return "expired";
  if (agent.live === false) return "approver_left";
  return agent.lastSeenAt && now - agent.lastSeenAt.getTime() < ACTIVE_AGENT_WINDOW_MS ? "active" : "idle";
}

/** When an agent's access ends: the sooner of its own end and its parent's; null for a key. */
export function agentAccessEnds(agent: { accessExpiresAt: Date | null }, parent?: { accessExpiresAt: Date | null }): Date | null {
  const ends = [agent.accessExpiresAt, parent?.accessExpiresAt].filter((date): date is Date => !!date);
  return ends.sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
}

/** How an agent connects: signed in through the browser, with a fixed key, or naming itself on its parent's key. */
export type AgentConnection = "oauth" | "key" | "shared_key";

export const AGENT_CONNECTION_META: Record<AgentConnection, EnumMeta> = {
  oauth: { label: "OAuth sign-in", tone: "accent" },
  key: { label: "Fixed key", tone: "neutral" },
  shared_key: { label: "Shared key", tone: "neutral" },
};

/** What a person does with a webhook's signing secret: keep it, have a new one made, or give the endpoint's own. */
export const WEBHOOK_SECRET_CHOICES = ["keep", "generate", "own"] as const;
export type WebhookSecretChoice = (typeof WEBHOOK_SECRET_CHOICES)[number];

/** How a listed agent connects, from its row. */
export function agentConnection(agent: { authKind: "key" | "oauth" | "system"; sharesParentKey: boolean }): AgentConnection {
  if (agent.sharesParentKey) return "shared_key";
  return agent.authKind === "oauth" ? "oauth" : "key";
}
