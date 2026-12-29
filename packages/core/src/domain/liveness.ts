import { aliasedTable, and, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import { agents, member } from "../schema";

const parent = aliasedTable(agents, "live_parent");

/**
 * One agent's own standing: not revoked, not lapsed, and a key (or the deployment's own agent, which
 * has no credential) or an approver who is still a member.
 */
function standing(agent: typeof agents): SQL {
  return and(
    isNull(agent.revokedAt),
    or(isNull(agent.accessExpiresAt), gt(agent.accessExpiresAt, sql`now()`)),
    or(
      inArray(agent.authKind, ["key", "system"]),
      sql`exists (select 1 from ${member} where ${member.organizationId} = ${agent.tenantId} and ${member.userId} = ${agent.createdByUserId})`,
    ),
  )!;
}

/**
 * Whether a row of `agents` may act now. Every credential path, every webhook and every stream reads
 * agents through this, so revoking, expiry and an approver leaving cut an agent off on its next
 * request. A sub-agent also needs its parent to stand. Sub-agents go one level deep.
 */
export function liveAgent(): SQL {
  return and(
    standing(agents),
    or(
      isNull(agents.parentAgentId),
      sql`exists (select 1 from ${agents} as ${sql.identifier("live_parent")} where ${parent.tenantId} = ${agents.tenantId} and ${parent.id} = ${agents.parentAgentId} and ${standing(parent)})`,
    ),
  )!;
}
