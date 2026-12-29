import { sql } from "drizzle-orm";
import { customType, pgEnum, text, timestamp } from "drizzle-orm/pg-core";

import { AGENT_ACCESS_LEVELS } from "../lib/permissions";
import { organization } from "./auth";

/**
 * Who can act: a person, an agent, or the deployment itself (a cron job, a feed poller). `system`
 * is a superset of what either product had alone; adding it to an existing enum is additive.
 */
export const ACTOR_TYPES = ["user", "agent", "system"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const actorTypeEnum = pgEnum("actor_type", ACTOR_TYPES);
export const agentAuthKindEnum = pgEnum("agent_auth_kind", ["key", "oauth", "system"]);
export const agentAccessLevelEnum = pgEnum("agent_access_level", AGENT_ACCESS_LEVELS);

export const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });

export const timestampTz = (name: string) => timestamp(name, { withTimezone: true });

/** Every tenant-owned table's first column: cascade-deleted with the tenant. */
export const tenantId = () =>
  text("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export const timestamps = {
  createdAt: timestampTz("created_at").notNull().defaultNow(),
  updatedAt: timestampTz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Who created a row. The name is denormalized so history survives renames and revocations. */
export const createdBy = {
  createdByType: actorTypeEnum("created_by_type").notNull(),
  createdById: text("created_by_id").notNull(),
  createdByName: text("created_by_name").notNull(),
};

/** A generated `tsvector` column named `search` from a weighted expression. */
export const searchVector = (weighted: string) => tsvector("search").generatedAlwaysAs(sql.raw(weighted));

/** Title above description, the usual weighting. */
export const TITLE_DESCRIPTION_SEARCH =
  "setweight(to_tsvector('english', coalesce(title, '')), 'A') || " +
  "setweight(to_tsvector('english', coalesce(description, '')), 'B')";
