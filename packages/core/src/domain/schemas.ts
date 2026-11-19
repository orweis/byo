import { z } from "zod";

import { AGENT_LIFETIME_DAYS } from "../lib/agents";
import { CORE_LIMITS, TENANT_SLUG_PATTERN } from "../lib/limits";
import { AGENT_ACCESS_LEVELS } from "../lib/permissions";
import { product } from "../product";

/** Input schemas of the framework's services. Product vocabulary is checked at parse time, not import time. */

export const Empty = z.object({});
export const Name = z.string().trim().min(1).max(CORE_LIMITS.name);

/** One of the product's webhook topics. */
const topic = z.string().refine((value) => product().events.topics.includes(value), {
  error: (issue) => `Unknown topic "${String(issue.input)}". Topics: ${product().events.topics.join(", ")}.`,
});
/** One of the product's watched entity types. */
const watchedType = z.string().refine((value) => product().events.watchedEntityTypes.includes(value), {
  error: (issue) => `Agents cannot watch "${String(issue.input)}". Watchable: ${product().events.watchedEntityTypes.join(", ") || "nothing"}.`,
});

export const CreateAgentInput = z.object({
  name: Name,
  parentAgentId: z.string().trim().min(1).optional().describe("Issue it as a sub-agent of this agent"),
});
export const ApproveAgentInput = z.object({
  name: Name,
  level: z.enum(AGENT_ACCESS_LEVELS),
  lifetimeDays: z.coerce.number().pipe(z.literal(AGENT_LIFETIME_DAYS)),
  oauthClientId: z.string().trim().min(1).max(CORE_LIMITS.url),
});
export const AgentRefInput = z.object({ agentId: z.string().trim().min(1) });
export const CreateSubagentInput = z.object({
  name: Name,
  purpose: z.string().trim().max(CORE_LIMITS.purpose).default("").describe("What it does for you, in a line: 'Researches vendors'"),
});

export const CreateTenantInput = z.object({
  name: Name,
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(new RegExp(`^${TENANT_SLUG_PATTERN}$`), `Use lowercase letters, numbers, and dashes (max ${CORE_LIMITS.slug}).`),
});

export const MAX_WEBHOOK_HEADERS = 10;
/** Headers the server sets itself, or that would change how the request is framed or routed. */
const RESERVED_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "expect",
  "te",
  "trailer",
  "user-agent",
  "proxy-authorization",
]);
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

export const WebhookHeaders = z
  .record(z.string(), z.string().max(CORE_LIMITS.headerValue))
  .superRefine((headers, issue) => {
    const names = Object.keys(headers);
    if (names.length > MAX_WEBHOOK_HEADERS) issue.addIssue({ code: "custom", message: `At most ${MAX_WEBHOOK_HEADERS} headers.` });
    const seen = new Set<string>();
    for (const name of names) {
      const lower = name.toLowerCase();
      if (!HEADER_NAME.test(name)) issue.addIssue({ code: "custom", message: `"${name}" is not a valid header name.` });
      else if (RESERVED_HEADERS.has(lower) || lower.startsWith(`${product().headerPrefix.toLowerCase()}-`)) issue.addIssue({ code: "custom", message: `${product().name} sets "${name}" itself; use another header.` });
      if (seen.has(lower)) issue.addIssue({ code: "custom", message: `"${name}" is given twice.` });
      seen.add(lower);
      if (/[\r\n\0]/.test(headers[name]!)) issue.addIssue({ code: "custom", message: `The value of "${name}" must be one line.` });
    }
  });

export const RegisterWebhookInput = z.object({
  url: z.string().trim().min(1).max(CORE_LIMITS.url).describe("Your HTTPS endpoint. It receives signed JSON POSTs"),
  topics: z.array(topic).min(1).optional().describe("The topics to hear; all of them when left out"),
  scope: z
    .enum(["related", "all"])
    .optional()
    .describe("related: only what you follow (what you worked on, plus watch). all: every change in the tenant within the topics"),
  headers: WebhookHeaders.optional().describe(
    "Headers your endpoint requires on every request, e.g. {\"Authorization\": \"Bearer <your endpoint's key>\"}. Stored encrypted and never shown again. Omit to keep the ones already registered; {} removes them",
  ),
});
export const WebhookRefInput = z.object({ agentId: z.string().trim().min(1).optional() });
export const WatchInput = z.object({ entityType: watchedType, entityId: z.string().trim().min(1) });
export const ListWatchesInput = z.object({ entityType: watchedType.optional() });

export const ActivityInput = z.object({
  since: z.iso.datetime({ offset: true }).optional().describe("Only events at or after this ISO timestamp (pass the newest createdAt you have seen)"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
