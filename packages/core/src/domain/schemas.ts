import { z } from "zod";

import { AGENT_LIFETIME_DAYS, WEBHOOK_SECRET_CHOICES } from "../lib/agents";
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
/** Reconnects one of the approver's own agents, chosen by id, whatever the client calls itself. */
export const ReconnectAgentInput = ApproveAgentInput.omit({ name: true }).extend({ agentId: z.string().trim().min(1).max(CORE_LIMITS.name) });
/** Gives an agent more time without signing in again: `lifetimeDays` from now, one of the lifetimes an approval can have. */
export const ExtendAgentInput = ApproveAgentInput.pick({ lifetimeDays: true }).extend({ agentId: z.string().trim().min(1).max(CORE_LIMITS.name) });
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

/** Deleting a tenant: its name typed, and whichever proofs the person's account asks for. */
export const DeleteTenantInput = z.object({
  confirm: z.string().trim().max(CORE_LIMITS.name),
  password: z.string().max(CORE_LIMITS.passwordMax).optional().transform((value) => value || undefined),
  code: z
    .string()
    .trim()
    .max(16)
    .optional()
    .transform((value) => value?.replace(/\s+/g, "") || undefined),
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

/** What is wrong with a custom header's name, or null. */
function headerNameProblem(name: string): string | null {
  const lower = name.toLowerCase();
  if (!HEADER_NAME.test(name)) return `"${name}" is not a valid header name.`;
  if (RESERVED_HEADERS.has(lower) || lower.startsWith(`${product().headerPrefix.toLowerCase()}-`)) return `${product().name} sets "${name}" itself; use another header.`;
  return null;
}

/** Header names: valid, not the product's own, each once, at most `MAX_WEBHOOK_HEADERS`. */
function checkHeaderNames(names: string[], issue: z.core.$RefinementCtx): void {
  if (names.length > MAX_WEBHOOK_HEADERS) issue.addIssue({ code: "custom", message: `At most ${MAX_WEBHOOK_HEADERS} headers.` });
  const seen = new Set<string>();
  for (const name of names) {
    const problem = headerNameProblem(name);
    if (problem) issue.addIssue({ code: "custom", message: problem });
    if (seen.has(name.toLowerCase())) issue.addIssue({ code: "custom", message: `"${name}" is given twice.` });
    seen.add(name.toLowerCase());
  }
}

const oneLine = (headers: Record<string, string | null>, issue: z.core.$RefinementCtx) => {
  for (const [name, value] of Object.entries(headers)) {
    if (value !== null && /[\r\n\0]/.test(value)) issue.addIssue({ code: "custom", message: `The value of "${name}" must be one line.` });
  }
};

export const WebhookHeaders = z.record(z.string(), z.string().max(CORE_LIMITS.headerValue)).superRefine((headers, issue) => {
  checkHeaderNames(Object.keys(headers), issue);
  oneLine(headers, issue);
});

const WebhookUrl = z.string().trim().min(1).max(CORE_LIMITS.url);

export const RegisterWebhookInput = z.object({
  url: WebhookUrl.describe("Your HTTPS endpoint. It receives signed JSON POSTs"),
  topics: z.array(topic).min(1).optional().describe("The topics to hear; all of them when left out"),
  scope: z
    .enum(["related", "all"])
    .optional()
    .describe("related: only what you follow (what you worked on, plus watch). all: every change in the tenant within the topics"),
  headers: WebhookHeaders.optional().describe(
    "Headers your endpoint requires on every request, e.g. {\"Authorization\": \"Bearer <your endpoint's key>\"}. Stored encrypted and never shown again. Omit to keep the ones already registered; {} removes them",
  ),
  needsHeaders: z
    .array(z.string().trim())
    .superRefine(checkHeaderNames)
    .optional()
    .describe(
      "Names of headers your endpoint requires whose values you do not hold, e.g. [\"Authorization\"]. A person fills them in on the webhook's page (the result's setupUrl), and deliveries wait in the queue until they do. Omit to keep what is still missing; [] says nothing is",
    ),
});

/**
 * A person adds or completes an agent's webhook in the app. Header values are write-only: `null`
 * keeps the value already stored under that name, and a stored name left out is removed. The
 * signing secret is kept, or a new one is made (shown once), or the endpoint's own is used.
 */
export const ConfigureWebhookInput = z
  .object({
    agentId: z.string().trim().min(1),
    url: WebhookUrl,
    topics: z.array(topic).min(1),
    scope: z.enum(["related", "all"]).optional(),
    headers: z
      .record(z.string(), z.string().max(CORE_LIMITS.headerValue).nullable())
      .default({})
      .superRefine((headers, issue) => {
        checkHeaderNames(Object.keys(headers), issue);
        oneLine(headers, issue);
      }),
    secret: z.enum(WEBHOOK_SECRET_CHOICES).default("keep"),
    signingSecret: z.string().trim().max(CORE_LIMITS.webhookSecret).optional(),
  })
  .superRefine((input, issue) => {
    if (input.secret === "own" && (input.signingSecret ?? "").length < CORE_LIMITS.webhookSecretMin) {
      issue.addIssue({ code: "custom", path: ["signingSecret"], message: `Paste your endpoint's signing secret, at least ${CORE_LIMITS.webhookSecretMin} characters.` });
    }
  });
export const WebhookRefInput = z.object({ agentId: z.string().trim().min(1).optional() });
export const WatchInput = z.object({ entityType: watchedType, entityId: z.string().trim().min(1) });
export const ListWatchesInput = z.object({ entityType: watchedType.optional() });

export const ActivityInput = z.object({
  since: z.iso.datetime({ offset: true }).optional().describe("Only events at or after this ISO timestamp (pass the newest createdAt you have seen)"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
