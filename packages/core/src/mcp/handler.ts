import type { AuthInfo, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { z } from "zod";

import type { OAuthTokenVerifier } from "../auth/oauth";
import { appUrl, mcpResourceTarget, mcpResourceUrl } from "../config";
import type { Db } from "../db/client";
import { agentContext, authenticateAgentToken, resolveNamedSubagent, resolveOAuthAgent, type AgentPrincipal } from "../domain/agents";
import { agentRole } from "../domain/context";
import { forbidden } from "../domain/errors";
import type { AgentAccessLevel } from "../lib/permissions";
import { product } from "../product";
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
}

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

function registerTool(server: McpServer, tool: McpTool, getDb: () => Db): void {
  server.registerTool(
    tool.name,
    { title: tool.title, description: tool.description, inputSchema: tool.inputSchema.extend({ actingAs: actingAsField() }), annotations: tool.annotations },
    async (raw: unknown, call: ToolCallContext) => {
      const { actingAs, ...input } = raw as { actingAs?: string };
      try {
        const ctx = await toolContext(getDb(), call, actingAs || undefined);
        if (!ctx) return toolError(new Error("MCP request reached a tool without verified agent credentials"));
        // The list is the token's level; a sub-agent named by actingAs may hold less, so check the one acting.
        if (!toolAllowed(tool, ctx.actor)) return toolError(forbidden("Your access level does not allow this tool. Ask a person to reconnect you with more access."));
        return tool.execute(ctx, input);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

/** Registers what an agent of this level may use: `tools/list` shows exactly these. */
export function registerServer(server: McpServer, options: McpEndpointOptions, level: AgentAccessLevel): void {
  const actor = { type: "agent", id: "", name: "", role: agentRole(level) } as const;
  for (const tool of options.tools) if (toolAllowed(tool, actor)) registerTool(server, tool, options.getDb);
  for (const prompt of options.prompts ?? []) {
    server.registerPrompt(prompt.name, { title: prompt.title, description: prompt.description }, () => ({
      description: prompt.description,
      messages: [{ role: "user", content: { type: "text", text: prompt.text } }],
    }));
  }
}

/**
 * The remote MCP endpoint, for `/mcp` and every tenant's `/mcp/w/<slug>`. Every request must carry
 * `Authorization: Bearer` with a fixed key or an OAuth access token; the agent's row alone decides
 * the tenant and the acting agent, never the tool input, and a tenant's own URL refuses a credential
 * whose agent works elsewhere. Each access level gets its own server, so Read agents see only
 * read-only tools.
 */
export function createMcpEndpoint(options: McpEndpointOptions): (request: Request) => Promise<Response> {
  const { getDb, verifyOAuthToken } = options;
  // mcp-handler fixes the tool list when it builds a handler, so each level gets its own, made on first use.
  const handlers = new Map<AgentAccessLevel, (request: Request) => Promise<Response>>();
  const handlerFor = (level: AgentAccessLevel) => {
    let handler = handlers.get(level);
    if (!handler) {
      const { id, version } = product();
      handler = createMcpHandler((server) => registerServer(server, options, level), { serverInfo: { name: id, version }, instructions: options.instructions });
      handlers.set(level, handler);
    }
    return handler;
  };
  const handler = (request: Request & { auth?: AuthInfo }) => {
    const principal = (request.auth?.extra as AuthExtra | undefined)?.principal;
    if (!principal) return Promise.resolve(new Response("Unauthorized", { status: 401 }));
    return handlerFor(principal.agent.level)(request);
  };

  const authenticate = async (bearerToken: string, slug: string | null): Promise<AgentPrincipal | null> => {
    let principal: AgentPrincipal | null;
    if (bearerToken.startsWith(product().tokenPrefix)) principal = await authenticateAgentToken(getDb(), bearerToken);
    else {
      const verified = await verifyOAuthToken(bearerToken, mcpResourceUrl(slug ?? undefined));
      principal = verified && (await resolveOAuthAgent(getDb(), verified.agentId, verified));
    }
    return principal && (slug === null || principal.tenant.slug === slug) ? principal : null;
  };

  const verifierFor =
    (slug: string | null) =>
    async (request: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
      if (!bearerToken) return undefined;
      const token = await authenticate(bearerToken, slug);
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
    const target = mcpResourceTarget(`${appUrl()}${new URL(request.url).pathname}`);
    if (!target) return Promise.resolve(new Response("Not found", { status: 404 }));
    // resourceUrl keeps the challenge on the real address, whatever X-Forwarded-Host says.
    return withMcpAuth(handler, verifierFor(target.slug), {
      required: true,
      resourceMetadataPath: `/.well-known/oauth-protected-resource${product().paths.mcp(target.slug ?? undefined)}`,
      resourceUrl: appUrl(),
    })(request);
  };
}
