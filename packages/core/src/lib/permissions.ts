/**
 * Authorization vocabulary shared by every BYO product. The matrix itself is the product's
 * (`ProductConfig.permissions`); these are the actions the framework's own services check, and the
 * pure helpers that read a matrix. Client-safe: pickers read the same table the server enforces.
 */

/** Actions the framework's services check. A product's `actions` must include all of them. */
export const CORE_ACTIONS = [
  /** Approve an agent that signed in with OAuth (up to Write unless the role also holds agent:manage). */
  "agent:connect",
  /** Revoke and archive agents the actor did not approve; offered Admin when approving. */
  "agent:manage",
  /** Issue fixed keys, which never expire: people only. */
  "agent:issue_key",
  /** An agent issues keys for, or names, its own sub-agents. */
  "agent:delegate",
  /** Register an agent's own webhook; owners and admins remove any. */
  "webhook:manage",
  /** Invite and remove members, change roles. */
  "member:manage",
] as const;
export type CoreAction = (typeof CORE_ACTIONS)[number];

/** Member roles, as Better Auth's organization plugin stores them. */
export const MEMBER_ROLES = ["owner", "admin", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export const INVITABLE_ROLES = ["member", "admin"] as const satisfies readonly MemberRole[];

/** How much an agent may do: read the tenant, contribute to it, or also manage other agents. */
export const AGENT_ACCESS_LEVELS = ["read", "write", "admin"] as const;
export type AgentAccessLevel = (typeof AGENT_ACCESS_LEVELS)[number];

export const AGENT_ROLES = ["agent_read", "agent_write", "agent_admin"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/**
 * Every role the matrix lists. `platform_admin` is the operator's read-only view of every tenant;
 * `system` is the deployment itself (a cron job, a feed poller) and usually holds nothing.
 */
export const POLICY_ROLES = [...MEMBER_ROLES, "platform_admin", ...AGENT_ROLES, "system"] as const;
export type PolicyRole = (typeof POLICY_ROLES)[number];

export type PermissionMatrix<A extends string = string> = Readonly<Record<PolicyRole, readonly A[]>>;

/** The role an agent acts with at an access level. */
export function agentRole(level: AgentAccessLevel): AgentRole {
  return `agent_${level}`;
}

/** Whether a role, by name, holds an action. A name the matrix does not know holds nothing. */
export function roleCan<A extends string>(matrix: PermissionMatrix<A>, role: string, action: A): boolean {
  return Object.hasOwn(matrix, role) && matrix[role as PolicyRole].includes(action);
}

/** Better Auth stores roles as a comma-separated list (or none); BYO uses the most privileged one. */
export function toMemberRole(raw: string | null): MemberRole {
  const roles = (raw ?? "").split(",").map((role) => role.trim());
  if (roles.includes("owner")) return "owner";
  if (roles.includes("admin")) return "admin";
  return "member";
}

/**
 * The levels a person of this role may grant: Admin only with `agent:manage`, since an Admin agent
 * holds it; any other role stops at Write.
 */
export function grantableLevels(matrix: PermissionMatrix, role: string): readonly AgentAccessLevel[] {
  return roleCan(matrix, role, "agent:manage") ? AGENT_ACCESS_LEVELS : ["read", "write"];
}

/** The highest level a person of this role may grant. */
export function highestGrantableLevel(matrix: PermissionMatrix, role: MemberRole): AgentAccessLevel {
  const levels = grantableLevels(matrix, role);
  return levels[levels.length - 1]!;
}

/** The lower of two levels. */
export function lowerLevel(a: AgentAccessLevel, b: AgentAccessLevel): AgentAccessLevel {
  return AGENT_ACCESS_LEVELS.indexOf(a) <= AGENT_ACCESS_LEVELS.indexOf(b) ? a : b;
}
