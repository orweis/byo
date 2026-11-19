/**
 * "Notes": the smallest BYO product, used by the framework's tests and as the worked example in the
 * docs. Its schema is the framework's tables plus one of its own.
 */
import { foreignKey, index, pgTable, text, unique } from "drizzle-orm/pg-core";

import { createdBy, searchVector, tenantId, timestamps } from "../../src/schema";

export * from "../../src/schema";

export const notes = pgTable(
  "notes",
  {
    id: text("id").primaryKey(),
    tenantId: tenantId(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** A note an agent proposes stays a draft until a person publishes it. */
    status: text("status", { enum: ["draft", "published"] }).notNull().default("draft"),
    parentId: text("parent_id"),
    ...createdBy,
    ...timestamps,
    search: searchVector("setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(body, '')), 'B')"),
  },
  (t) => [
    unique("notes_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "notes_parent_fk", columns: [t.tenantId, t.parentId], foreignColumns: [t.tenantId, t.id] }),
    index("notes_search_idx").using("gin", t.search),
  ],
);
