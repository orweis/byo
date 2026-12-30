/**
 * The product a deployment runs. BYO is a framework, not an app: everything that names the product
 * (its brand, its key prefix, its headers, its environment variables), its authorization matrix and
 * how its events reach agents is configured here, once per process, with `defineProduct`.
 *
 * A deployment is one product, so the configuration is process-wide, the way Next's config is. Apps
 * call `defineProduct` in one module (conventionally `src/byo.ts`) that every server entry point
 * imports; tests call it in their setup file.
 */

import { CORE_ACTIONS, type CoreAction, type PermissionMatrix, type PolicyRole } from "./lib/permissions";

export interface EventRouting {
  /** Every topic a webhook or stream may subscribe to ("tasks", "decisions", ...). */
  topics: readonly string[];
  /** Which topics an event belongs to. An event with none is logged but never delivered. */
  topicsOf: (action: string) => readonly string[];
  /**
   * Entity types agents follow (`watches.entity_type`): acting on one makes the acting agent a
   * watcher of it. Empty means the product has no watches: every listener hears its topics
   * workspace-wide (one shared desk).
   */
  watchedEntityTypes: readonly string[];
  /**
   * The objects an event concerns, beyond the entity itself, each with the reason a watcher of it
   * hears the event ("in_watched_goal"). The entity itself is added by the framework when watched.
   */
  related?: (event: RoutedEvent) => readonly { type: string; id: string; reason: string }[];
  /**
   * Reasons an agent hears an event whatever it watches: an answer to its own question
   * ("asked_by_you"), a task handed to it by name ("handed_to_you"). `inTopics` says whether the
   * event is in the listener's topics.
   */
  direct?: (event: RoutedEvent, agentId: string, inTopics: boolean) => readonly string[];
  /**
   * A watch reason that delivers every later change whatever the topics, mapped to the delivery
   * reason ({ handoff: "handed_off_by_you" }). The agent a sub-agent works for hears them too.
   */
  stickyWatchReasons?: Readonly<Record<string, string>>;
  /**
   * Events addressed to one agent, by action, with the reason it hears them: a handoff
   * ({ "task.handed_off": "handed_to_you" }), a message, a wake-up. The event's data names the
   * recipient as `toAgentId`; it hears the event whatever it subscribes to, even when the action has
   * no topic. The agent it works for hears it too, with the recipient named in `forAgents`, since a
   * sub-agent rarely listens itself.
   */
  addressed?: Readonly<Record<string, string>>;
  /**
   * What the text sent to a Claude Code routine says about an event beyond its summary: a mark before
   * its line ("RETRY 2: ") and a line of advice under the heading, given once however many events ask.
   */
  routineNote?: (event: { action: string; data: Record<string, unknown>; reasons: readonly string[] }) => { mark?: string; advice?: string } | null;
  /** Actions `listActivity` leaves out: signals to one agent, which are not news to the others. */
  quietActions?: readonly string[];
  /**
   * Runs after events are recorded and routed, in the same transaction: where a product queues push
   * notifications or wakes its own engines. Use `onCommit` for anything outside the database.
   */
  onRecorded?: (ctx: import("./domain/context").Ctx, events: readonly RoutedEvent[]) => void | Promise<void>;
  /** Actions that end every watch on their entity ("memory.forgotten"). */
  unwatchActions?: readonly string[];
  /** The reason a scope "all" listener hears an event nothing else gave it. Default: ["workspace"]. */
  scopeAllReasons?: (topics: readonly string[]) => readonly string[];
  /** The scope a webhook gets when it registers without one. Default "related" with watches, else "all". */
  defaultScope?: "related" | "all";
  /**
   * Titles of watched objects by id, for `list_watches`, and the check that a `watch` names one that
   * exists in the tenant (a missing id is left out of the map). Required when anything is watchable.
   */
  describeWatched?: (ctx: import("./domain/context").Ctx, entityType: string, ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

/** The slice of an event that routing reads. */
export interface RoutedEvent {
  id: number;
  action: string;
  entityType: string;
  entityId: string;
  data: Record<string, unknown>;
}

export interface ProductConfig<A extends string = string> {
  /** Display name, as people read it: "Phean". */
  name: string;
  /** Lowercase identifier: MCP server name, webhook payload type (`<id>.events`), key derivation salt. */
  id: string;
  version: string;
  /** Prefix of fixed agent keys ("phn_"). Ends in an underscore. */
  tokenPrefix: string;
  /** Prefix of the product's HTTP headers ("Phean" gives Phean-Signature, Phean-Agent-Name, ...). */
  headerPrefix: string;
  /** Prefix of the product's environment variables ("PHEAN" gives PHEAN_WEBHOOK_KEY, ...). */
  envPrefix: string;
  /** What a tenant is called in messages agents and people read: "workspace", "notebook". */
  tenantNoun: string;
  /** Every action the product authorizes, including the framework's `CORE_ACTIONS`. */
  actions: readonly A[];
  /** Which actions each role holds. Must include every role in `POLICY_ROLES`. */
  permissions: PermissionMatrix<A>;
  /** The action that lets an actor read the tenant ("workspace:read", "notes:read"). */
  readAction: A;
  /**
   * The action that lets an agent call a tool that is not read-only. Read agents lack it, so their
   * MCP server lists only read-only tools ("task:write" in Phean).
   */
  writeAction: A;
  /** Messages for refusals, by action, so an agent learns what to do instead. */
  denials?: Partial<Record<A, string>>;
  events: EventRouting;
  /** The work agents hold, for the approval dialog and for handing it over, and how many sub-agents each may run. */
  agents?: AgentWork;
  /** One-time invites that an agent can connect through; without it there are no join addresses. */
  invites?: McpInvites;
  /** In-app paths the framework links to. */
  paths: ProductPaths;
  /** The in-app path a webhook payload links an event to; the tenant's home when left out or null. */
  eventPath?: (tenantSlug: string, event: { entityType: string; entityId: string; action: string }) => string | null;
  /** Turns an id into the in-app path of the thing it names (by prefix), for `withUrls`. */
  linkOf?: (tenantSlug: string, id: string) => string | null;
}

export interface AgentWork {
  /**
   * How much open work these agents and their sub-agents hold (claimed tasks), by the id of the
   * top-level agent. Agents with none may be left out.
   */
  openClaims?: (ctx: import("./domain/context").Ctx, agentIds: readonly string[]) => Promise<ReadonlyMap<string, number>>;
  /** Sub-agents one agent may run at once: 20 unless set. */
  maxSubagents?: number;
}

/**
 * Join addresses: the shared MCP endpoint reached through an invite (`/mcp/join/<token>`), so that
 * connecting and accepting the invite are one step. The invites themselves are the product's.
 */
export interface McpInvites {
  /** The whole token, anchored: /^phi_[A-Za-z0-9_-]{43}$/. */
  tokenPattern: RegExp;
  /** Whether a token names an invite that can still be used. */
  isOpen: (db: import("./db/client").Db, token: string) => Promise<boolean>;
}

export interface ProductPaths {
  /** The tenant's MCP endpoint; without a slug, the shared one. Default `/mcp` and `/mcp/w/<slug>`. */
  mcp?: (slug?: string) => string;
  /** An invite's join address, when the product has `invites`. Default `/mcp/join/<token>`. */
  mcpJoin?: (token: string) => string;
  /** Where a person sets up an agent's webhook. Default `<tenant>/agents/<agentId>/webhook`. */
  agentWebhook?: (slug: string, agentId: string) => string;
  /** The OAuth approval dialog. Default `/oauth/approve`. */
  approve?: string;
  /** Sign-in page. Default `/sign-in`. */
  signIn?: string;
  /** A tenant's home. Default `/w/<slug>`. */
  tenant?: (slug: string) => string;
  /** The list of the viewer's tenants. Default `/<tenantNoun>s` ("/workspaces", "/notebooks"). */
  tenants?: string;
  /** The way into the app: the last tenant opened, or the list (`openLastTenant`). Default `/w`. */
  app?: string;
}

export interface Product<A extends string = string> extends ProductConfig<A> {
  /** `Phean-Signature` */
  signatureHeader: string;
  /** `phean-agent-name` (lowercase, as Fetch's Headers reads it) */
  agentNameHeader: string;
  webhookIdHeader: string;
  deliveryIdHeader: string;
  /** Reads `<ENV_PREFIX>_<name>`. */
  env: (name: string) => string | undefined;
  paths: Required<ProductPaths>;
}

let current: Product | null = null;

/**
 * Configures the product for this process and returns it. Validates the matrix: every framework
 * action must be known, and every role must be listed, so a typo fails at boot rather than as a
 * silent denial.
 */
export function defineProduct<const A extends string>(config: ProductConfig<A>): Product<A> {
  if (!/^[a-z][a-z0-9]*_$/.test(config.tokenPrefix)) throw new Error(`tokenPrefix must look like "abc_", not "${config.tokenPrefix}".`);
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(config.headerPrefix)) throw new Error("headerPrefix must be one word.");
  if (!/^[A-Z][A-Z0-9_]*$/.test(config.envPrefix)) throw new Error("envPrefix must be UPPER_SNAKE_CASE.");
  const known = new Set<string>(config.actions);
  for (const action of [...CORE_ACTIONS, config.readAction, config.writeAction]) {
    if (!known.has(action)) throw new Error(`The product's actions must include "${action}".`);
  }
  for (const [role, actions] of Object.entries(config.permissions) as [PolicyRole, readonly string[]][]) {
    for (const action of actions) if (!known.has(action)) throw new Error(`Role "${role}" holds unknown action "${action}".`);
  }
  const tenantPath = config.paths.tenant ?? ((slug: string) => `/w/${slug}`);
  const product: Product<A> = {
    ...config,
    signatureHeader: `${config.headerPrefix}-Signature`,
    agentNameHeader: `${config.headerPrefix.toLowerCase()}-agent-name`,
    webhookIdHeader: `${config.headerPrefix}-Webhook-Id`,
    deliveryIdHeader: `${config.headerPrefix}-Delivery-Id`,
    env: (name) => process.env[`${config.envPrefix}_${name}`],
    paths: {
      mcp: config.paths.mcp ?? ((slug) => (slug === undefined ? "/mcp" : `/mcp/w/${slug}`)),
      mcpJoin: config.paths.mcpJoin ?? ((token) => `/mcp/join/${token}`),
      agentWebhook: config.paths.agentWebhook ?? ((slug, agentId) => `${tenantPath(slug)}/agents/${agentId}/webhook`),
      approve: config.paths.approve ?? "/oauth/approve",
      signIn: config.paths.signIn ?? "/sign-in",
      tenant: tenantPath,
      tenants: config.paths.tenants ?? `/${config.tenantNoun}s`,
      app: config.paths.app ?? "/w",
    },
  };
  current = product as unknown as Product;
  return product;
}

/** The configured product. Throws when `defineProduct` has not run: an entry point forgot to import it. */
export function product(): Product {
  if (!current) throw new Error("BYO: no product is configured. Import the module that calls defineProduct() before using @byo/core.");
  return current;
}

export type { CoreAction };
