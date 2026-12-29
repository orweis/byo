import type { AuthInfo, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { z } from "zod";

import type { OAuthTokenVerifier } from "../auth/oauth";
import { appUrl, mcpResourceTarget } from "../config";
import type { Db } from "../db/client";
import { agentContext, authenticateAgentToken, noteToolCall, resolveNamedSubagent, resolveOAuthAgent, type AgentPrincipal } from "../domain/agents";
import { agentRole, type Ctx } from "../domain/context";
import { forbidden } from "../domain/errors";
import type { AgentAccessLevel } from "../lib/permissions";
import { product } from "../product";
import { skillsExtension, type LoadedSkill, type SkillFetchListener } from "./skills";
import { toolAllowed, toolError, type McpTool, type ToolContext } from "./tool";

/** A prompt the server offers (`prompts/list`): a reusable instruction an agent's person can run. */
export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  text: string;
}

export interface McpEndpointOptions {
  getDb: () => Db;
  /** Verifies OAuth access tokens: `deploymentVerifier(auth)` in an app, a test verifier in tests. */
  verifyOAuthToken: OAuthTokenVerifier;
  /** The product's tools, plus `coreTools()` for identity, sub-agents, webhooks and watches. */
  tools: readonly McpTool[];
  prompts?: readonly McpPrompt[];
  /** The server instructions every client reads on connect: the operating loop, etiquette, voice. */
  instructions: string;
  /** The product's agent skills: `() => loadSkills(path)`. Read once per process, on the first request. */
  skills?: () => Promise<LoadedSkill[]>;
  /**
   * After each tool call and each skill a client loads, for usage counts and analytics. Not awaited:
   * schedule the work (Next's `after`) rather than hold the answer. A failure never fails the call.
   */
  onToolCall?: (ctx: Ctx, call: ToolCallReport) => void;
}

export interface ToolCallReport {
  /** The tool's name, or `skill:<name>` for a skill. */
  tool: string;
  isError: boolean;
  /** Set on the agent's first call ever, and on its first of each UTC day. */
  milestone: "first_ever" | "first_today" | null;
}

/** After the skills fail to load, how long the endpoint serves without them before it tries again. */
export const SKILLS_RETRY_MS = 60_000;

interface AuthExtra {
  principal: AgentPrincipal;
  /** Public origin the agent connected to, so links point at the same deployment. */
  origin: string;
}

type ToolCallContext = Pick<ServerContext, "http">;

/**
 * Every tool takes `actingAs`: one key shared by several bots (a hub relaying for others, an
 * orchestrator's workers) names the bot behind each call, and the call is filed under that
 * sub-agent, exactly as the `<Product>-Agent-Name` header would file it. It never widens access.
 */
export const actingAsField = () =>
  z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe(
      `The name of the bot behind this call, when one ${product().name} key serves several (a hub relaying for other bots, an orchestrator's workers). The call is filed under that sub-agent of yours and shown to people by that name. Leave it out when you act as yourself.`,
    );

async function toolContext(db: Db, call: ToolCallContext, actingAs: string | undefined): Promise<ToolContext | null> {
  const extra = call.http?.authInfo?.extra as AuthExtra | undefined;
  if (!extra) return null;
  const principal = actingAs ? await resolveNamedSubagent(db, extra.principal, actingAs) : extra.principal;
  if (!principal) throw forbidden(`The sub-agent "${actingAs}" was revoked. Ask a ${product().tenantNoun} admin, or act under another name.`);
  return { ...agentContext(db, principal), url: (path) => new URL(path, extra.origin).toString(), accessEndsAt: principal.accessExpiresAt };
}

function reportCall(options: McpEndpointOptions, ctx: Ctx, call: ToolCallReport): void {
  try {
    options.onToolCall?.(ctx, call);
  } catch (error) {
    console.error("An MCP tool call listener failed", error);
  }
}

function registerTool(server: McpServer, tool: McpTool, options: McpEndpointOptions): void {
  const { getDb } = options;
  server.registerTool(
    tool.name,
    { title: tool.title, description: tool.description, inputSchema: tool.inputSchema.extend({ actingAs: actingAsField() }), annotations: tool.annotations },
    async (raw: unknown, call: ToolCallContext) => {
      const { actingAs, ...input } = raw as { actingAs?: string };
      try {
        const ctx = await toolContext(getDb(), call, actingAs || undefined);
        if (!ctx) return toolError(new Error("MCP request reached a tool without verified agent credentials"));
        // The list is the token's level; a sub-agent named by actingAs may hold less, so check the one acting.
        if (!toolAllowed(tool, ctx.actor)) {
          reportCall(options, ctx, { tool: tool.name, isError: true, milestone: null });
          return toolError(forbidden("Your access level does not allow this tool. Ask a person to reconnect you with more access."));
        }
        const milestone = await noteToolCall(ctx);
        const result = await tool.execute(ctx, input);
        reportCall(options, ctx, { tool: tool.name, isError: result.isError === true, milestone });
        return result;
      } catch (error) {
        // A call that threw (a revoked actingAs name, say) counts as an error, against the credential's agent.
        const extra = call.http?.authInfo?.extra as AuthExtra | undefined;
        if (extra) reportCall(options, agentContext(getDb(), extra.principal), { tool: tool.name, isError: true, milestone: null });
        return toolError(error);
      }
    },
  );
}

/** Registers what an agent of this level may use: `tools/list` shows exactly these. */
export function registerServer(server: McpServer, options: McpEndpointOptions, level: AgentAccessLevel): void {
  const actor = { type: "agent", id: "", name: "", role: agentRole(level) } as const;
  for (const tool of options.tools) if (toolAllowed(tool, actor)) registerTool(server, tool, options);
  for (const prompt of options.prompts ?? []) {
    server.registerPrompt(prompt.name, { title: prompt.title, description: prompt.description }, () => ({
      description: prompt.description,
      messages: [{ role: "user", content: { type: "text", text: prompt.text } }],
    }));
  }
}

/**
 * The remote MCP endpoint, for `/mcp`, every tenant's `/mcp/w/<slug>` and, for a product with
 * `invites`, `/mcp/join/<token>`. Every request must carry
 * `Authorization: Bearer` with a fixed key or an OAuth access token; the agent's row alone decides
 * the tenant and the acting agent, never the tool input, and a tenant's own URL refuses a credential
 * whose agent works elsewhere. Each access level gets its own server, so Read agents see only
 * read-only tools.
 */
export function createMcpEndpoint(options: McpEndpointOptions): (request: Request) => Promise<Response> {
  const { getDb, verifyOAuthToken } = options;
  // One skills extension serves every server the handlers build; the files are read once, on first use.
  // Skills are extra: if they cannot be loaded, the endpoint logs it and serves the tools without them,
  // and tries again on a request after SKILLS_RETRY_MS.
  const { skills: loadSkills } = options;
  const countFetch: SkillFetchListener = (skill, call) => {
    const extra = call.http?.authInfo?.extra as AuthExtra | undefined;
    if (extra) reportCall(options, agentContext(getDb(), extra.principal), { tool: `skill:${skill}`, isError: false, milestone: null });
  };
  let skills: Promise<ReturnType<typeof skillsExtension> | null> | undefined;
  let retryAt = 0;
  const skillsFor = () => {
    if (loadSkills && !skills && Date.now() >= retryAt) {
      skills = Promise.resolve()
        .then(loadSkills)
        .then(
          (loaded) => skillsExtension(loaded, countFetch),
          (error: unknown) => {
            console.error(`${product().name} could not load its skills; serving MCP without them`, error);
            skills = undefined;
            retryAt = Date.now() + SKILLS_RETRY_MS;
            return null;
          },
        );
    }
    return skills ?? Promise.resolve(null);
  };
  // mcp-handler fixes the tool list when it builds a handler, so each level gets its own, made on first use.
  const handlers = new Map<AgentAccessLevel, (request: Request) => Promise<Response>>();
  const handlerFor = (level: AgentAccessLevel) => {
    let handler = handlers.get(level);
    if (!handler) {
      const { id, version } = product();
      handler = createMcpHandler(
        async (server) => {
          registerServer(server, options, level);
          (await skillsFor())?.attach(server);
        },
        {
          serverInfo: { name: id, version },
          instructions: options.instructions,
          // mcp-handler drops errors (a server that failed to build, say) unless it is given somewhere to send them.
          onEvent: (event) => {
            if (event.type === "ERROR") console.error(`${product().name} MCP handler error`, event.context ?? "", event.error);
          },
        },
      );
      handlers.set(level, handler);
    }
    return handler;
  };
  const handler = (request: Request & { auth?: AuthInfo }) => {
    const principal = (request.auth?.extra as AuthExtra | undefined)?.principal;
    if (!principal) return Promise.resolve(new Response("Unauthorized", { status: 401 }));
    return handlerFor(principal.agent.level)(request);
  };

  const authenticate = async (bearerToken: string, slug: string | null, resource: string): Promise<AgentPrincipal | null> => {
    let principal: AgentPrincipal | null;
    if (bearerToken.startsWith(product().tokenPrefix)) principal = await authenticateAgentToken(getDb(), bearerToken);
    else {
      // The token's audience is the address it was granted for: the shared one, a tenant's, or an invite's join address.
      const verified = await verifyOAuthToken(bearerToken, resource);
      principal = verified && (await resolveOAuthAgent(getDb(), verified.agentId, verified));
    }
    return principal && (slug === null || principal.tenant.slug === slug) ? principal : null;
  };

  const verifierFor =
    (slug: string | null, resource: string) =>
    async (request: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
      if (!bearerToken) return undefined;
      const token = await authenticate(bearerToken, slug, resource);
      if (!token) return undefined;
      // A worker sharing its agent's key names itself, by header or (for clients that only take a URL) `?agent=`.
      const named = request.headers.get(product().agentNameHeader) ?? new URL(request.url).searchParams.get("agent");
      const principal = named ? await resolveNamedSubagent(getDb(), token, named) : token;
      if (!principal) return undefined;
      const extra: AuthExtra = { principal, origin: getPublicOrigin(request) };
      return { token: bearerToken, clientId: principal.agent.id, scopes: [], extra: { ...extra } };
    };

  return (request: Request) => {
    // The path names the endpoint; the configured address, not the request's host, makes it a resource.
    const resource = `${appUrl()}${new URL(request.url).pathname}`;
    const target = mcpResourceTarget(resource);
    if (!target) return Promise.resolve(new Response("Not found", { status: 404 }));
    const { paths } = product();
    const path = target.invite ? paths.mcpJoin(target.invite) : paths.mcp(target.slug ?? undefined);
    // resourceUrl keeps the challenge on the real address, whatever X-Forwarded-Host says.
    return withMcpAuth(handler, verifierFor(target.slug, resource), {
      required: true,
      resourceMetadataPath: `/.well-known/oauth-protected-resource${path}`,
      resourceUrl: appUrl(),
    })(request);
  };
}
