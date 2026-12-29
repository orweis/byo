/**
 * The framework's own tables: agent identities, the activity log, what agents follow, webhooks and
 * their outbox, realtime stream leases, and blob bytes for deployments without a blob store.
 *
 * Their SQL names and shapes are Phean's, so a product that grew from it migrates with no diff;
 * a product re-exports them from its schema index, and drizzle-kit generates their DDL into the
 * product's own migrations alongside its tables.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, unique, uniqueIndex } from "drizzle-orm/pg-core";

import { organization, user } from "./auth";
import { actorTypeEnum, agentAccessLevelEnum, agentAuthKindEnum, bytea, tenantId, timestamps, timestampTz } from "./helpers";

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    tenantId: tenantId(),
    name: text("name").notNull(),
    /** Null for an agent that signs in with OAuth: it holds no key of its own. */
    tokenHash: text("token_hash").unique(),
    tokenPrefix: text("token_prefix"),
    /**
     * `key`: a fixed key a person issued. `oauth`: it signed in through the OAuth flow and was
     * approved. `system`: the deployment itself, working as an agent of the tenant (`systemAgentContext`);
     * it has no credential and is never listed.
     */
    authKind: agentAuthKindEnum("auth_kind").notNull().default("key"),
    accessLevel: agentAccessLevelEnum("access_level").notNull().default("write"),
    /** When an OAuth approval lapses; null for keys. */
    accessExpiresAt: timestampTz("access_expires_at"),
    oauthClientId: text("oauth_client_id"),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    /** The agent this one works for, when it is a sub-agent (one level deep). */
    parentAgentId: text("parent_agent_id"),
    /** What a sub-agent does for its parent, in a line ("Researches vendors"). */
    purpose: text("purpose").notNull().default(""),
    /**
     * A detected sub-agent: it connects with its parent's token and names itself (the
     * `<Product>-Agent-Name` header). It has no token of its own; `token_hash` holds a placeholder
     * that no real token hashes to, which also keeps one row per name under a parent.
     */
    sharesParentKey: boolean("shares_parent_key").notNull().default(false),
    createdAt: timestampTz("created_at").notNull().defaultNow(),
    lastSeenAt: timestampTz("last_seen_at"),
    /**
     * The last UTC day it called an MCP tool (`noteToolCall`): null until its first call. Unlike
     * `last_seen_at`, issuing a token or opening a stream does not set it.
     */
    lastActiveDay: date("last_active_day", { mode: "string" }),
    revokedAt: timestampTz("revoked_at"),
    /**
     * When an OAuth agent was last renewed. An access token issued in an earlier second (its `iat`)
     * is refused, so the client a renewal replaced loses its hour-long token too. Null until renewed.
     */
    tokensNotBefore: timestampTz("tokens_not_before"),
    /** Set when a revoked agent is filed away, off the Agents list; only revoked agents are archived. */
    archivedAt: timestampTz("archived_at"),
  },
  (t) => [
    unique("agents_tenant_id_uq").on(t.tenantId, t.id),
    index("agents_tenant_idx").on(t.tenantId),
    // One live OAuth agent per person and name, so reconnecting renews instead of piling up.
    uniqueIndex("agents_oauth_name_uq")
      .on(t.tenantId, t.createdByUserId, t.name)
      .where(sql`${t.authKind} = 'oauth' and ${t.revokedAt} is null`),
    foreignKey({ name: "agents_parent_fk", columns: [t.tenantId, t.parentAgentId], foreignColumns: [t.tenantId, t.id] }),
  ],
);

/** The append-only activity log: every change, by whom, in the transaction that made it. */
export const events = pgTable(
  "events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: tenantId(),
    actorType: actorTypeEnum("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    summary: text("summary").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestampTz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("events_tenant_created_idx").on(t.tenantId, t.createdAt.desc()),
    index("events_tenant_entity_idx").on(t.tenantId, t.entityType, t.entityId),
    // The realtime stream reads a tenant's events after a cursor.
    index("events_tenant_id_idx").on(t.tenantId, t.id),
  ],
);

/**
 * The objects each agent follows. Acting on an object of a watched type makes the acting agent a
 * watcher; agents also add and remove watches themselves. Webhook routing reads this table.
 * `entity_type` and `reason` are the product's vocabulary (`EventRouting.watchedEntityTypes`).
 */
export const watches = pgTable(
  "watches",
  {
    tenantId: tenantId(),
    agentId: text("agent_id").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    /** Why the agent follows it: it acted on it (`auto`), asked to (`manual`), or a product reason (`handoff`). */
    reason: text("reason").notNull(),
    createdAt: timestampTz("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "watches_pk", columns: [t.agentId, t.entityType, t.entityId] }),
    foreignKey({ name: "watches_agent_fk", columns: [t.tenantId, t.agentId], foreignColumns: [agents.tenantId, agents.id] }).onDelete("cascade"),
    // Routing looks watchers up by the object an event is about.
    index("watches_entity_idx").on(t.tenantId, t.entityType, t.entityId),
  ],
);

/** One endpoint per agent, registered by the agent, called when something it follows changes. */
export const webhooks = pgTable(
  "webhooks",
  {
    id: text("id").primaryKey(),
    tenantId: tenantId(),
    agentId: text("agent_id").notNull(),
    url: text("url").notNull(),
    /** The signing secret, encrypted with the server's webhook key (AES-256-GCM). */
    secretCiphertext: text("secret_ciphertext").notNull(),
    /** Headers the endpoint requires (its own API key, say), as encrypted JSON; sent with every request. */
    headersCiphertext: text("headers_ciphertext"),
    /** Their names only, so people and the agent can see which are set without the values. */
    headerNames: text("header_names").array().notNull().default(sql`'{}'::text[]`),
    /**
     * Headers the agent said its endpoint needs but could not supply (it does not hold the key).
     * A person fills them in from the app; deliveries wait in the outbox until none are missing.
     */
    missingHeaderNames: text("missing_header_names").array().notNull().default(sql`'{}'::text[]`),
    /** The product's topics (`EventRouting.topics`). */
    topics: text("topics").array().notNull(),
    /** "related": what the agent follows. "all": every change in the tenant, within the topics. */
    scope: text("scope", { enum: ["related", "all"] }).notNull().default("related"),
    status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
    disabledReason: text("disabled_reason"),
    /** Failed sends in a row; resets on success. Drives backoff and disabling. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** Earliest time the dispatcher may send again (backoff after a failure). */
    nextAttemptAt: timestampTz("next_attempt_at").notNull().defaultNow(),
    /** Held by the dispatcher sending to this webhook, so sends stay one at a time and in order. */
    leaseUntil: timestampTz("lease_until"),
    lastSuccessAt: timestampTz("last_success_at"),
    lastFailureAt: timestampTz("last_failure_at"),
    lastStatus: integer("last_status"),
    lastError: text("last_error"),
    ...timestamps,
  },
  (t) => [
    unique("webhooks_agent_uq").on(t.agentId),
    foreignKey({ name: "webhooks_agent_fk", columns: [t.tenantId, t.agentId], foreignColumns: [agents.tenantId, agents.id] }).onDelete("cascade"),
    index("webhooks_tenant_idx").on(t.tenantId, t.status),
  ],
);

/**
 * The outbox: one row per (webhook, event), written in the same transaction as the event, so a
 * committed change always has its notifications and a rolled-back one never does.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: tenantId(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    eventId: bigint("event_id", { mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Why this agent gets the event, e.g. "watching:task", "asked_by_you", "workspace". */
    reasons: text("reasons").array().notNull(),
    /** The sub-agents of the webhook's agent that the event reached it for, when there were any. */
    forAgents: jsonb("for_agents").$type<{ id: string; name: string }[]>(),
    status: text("status", { enum: ["pending", "delivered", "dead"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestampTz("created_at").notNull().defaultNow(),
    deliveredAt: timestampTz("delivered_at"),
  },
  (t) => [
    unique("webhook_deliveries_event_uq").on(t.webhookId, t.eventId),
    // The dispatcher reads a webhook's pending deliveries oldest first.
    index("webhook_deliveries_pending_idx").on(t.webhookId, t.status, t.id),
  ],
);

/**
 * Open realtime streams, one lease per WebSocket, so the caps on streams hold across server
 * instances. `rootAgentId` is the agent itself, or the agent a sub-agent works for.
 */
export const realtimeStreams = pgTable(
  "realtime_streams",
  {
    id: text("id").primaryKey(),
    tenantId: tenantId(),
    rootAgentId: text("root_agent_id").notNull(),
    openedAt: timestampTz("opened_at").notNull().defaultNow(),
    renewedAt: timestampTz("renewed_at").notNull().defaultNow(),
  },
  (t) => [index("realtime_streams_tenant_idx").on(t.tenantId, t.rootAgentId, t.renewedAt)],
);

/** Blob bytes when no Vercel Blob store is configured (local development, tests, small deployments). */
export const documentBlobs = pgTable("document_blobs", {
  key: text("key").primaryKey(),
  tenantId: tenantId(),
  data: bytea("data").notNull(),
  createdAt: timestampTz("created_at").notNull().defaultNow(),
});

/**
 * A record of each deleted tenant, which outlives it on purpose and holds no customer content: who
 * deleted what, and whether its files have left the blob store (`domain/tenant-deletion.ts`). Not a
 * tenant table: it has no foreign key to the tenant.
 */
export const tenantDeletions = pgTable(
  "workspace_deletions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestampTz("at").notNull().defaultNow(),
    tenantId: text("tenant_id").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** Kept as they were, so the record survives the person's account. */
    deletedByUserId: text("deleted_by_user_id").notNull(),
    deletedByEmail: text("deleted_by_email").notNull(),
    deletedByName: text("deleted_by_name").notNull(),
    /** What went with it, by the product's own names. */
    counts: jsonb("counts").$type<Record<string, number>>().notNull(),
    /** When its files left the blob store: at once where bytes live in Postgres, else after commit, retried by a cron. */
    blobsClearedAt: timestampTz("blobs_cleared_at"),
    /** When clearing them was last tried, so the retry takes the longest-waiting first. */
    blobsAttemptedAt: timestampTz("blobs_attempted_at"),
  },
  (t) => [index("workspace_deletions_at_idx").on(t.at.desc())],
);

export type TenantDeletionRow = typeof tenantDeletions.$inferSelect;
export type AgentRow = typeof agents.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type WatchRow = typeof watches.$inferSelect;
export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
