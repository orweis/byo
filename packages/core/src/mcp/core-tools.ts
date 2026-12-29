
import { product } from "../product";
import { createSubagent, listAgents, listMemberNames, revokeAgent } from "../domain/agents";
import { listActivity } from "../domain/events";
import { Empty } from "../domain/schemas";
import { deleteWebhook, getWebhook, listWatches, pingWebhook, registerWebhook, unwatch, watch } from "../domain/webhooks";
import { can } from "../domain/policy";
import { defineTool, serviceTool, type McpTool, type ToolContext } from "./tool";

export interface CoreToolOptions {
  /** Extra fields `whoami` returns (the board's stages, the newsroom's profile). */
  whoami?: (ctx: ToolContext) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Leave out tools the product replaces with its own. */
  exclude?: readonly string[];
}

/**
 * The tools every BYO product offers: identity, the activity cursor, sub-agents, webhooks and
 * watches, and agent management for Admin agents. A product lists them beside its own:
 *
 *   createMcpEndpoint({ tools: [...coreTools({ whoami }), ...PRODUCT_TOOLS], ... })
 *
 * Watch tools appear only when the product has watchable entity types.
 */
export function coreTools(options: CoreToolOptions = {}): McpTool[] {
  const { name, tenantNoun, actions, events, signatureHeader, id, paths } = product();
  const watchable = events.watchedEntityTypes;
  const tools: McpTool[] = [
    defineTool({
      name: "whoami",
      title: "Who am I",
      description: `Your agent identity, your access level (read, write or admin) and when your access ends (accessEndsAt; null for a key that does not lapse), the ${tenantNoun} you are connected to, what you may do, and the link to share with people. Call it first in every session.`,
      input: Empty,
      readOnly: true,
      run: async (ctx) => ({
        agent: { id: ctx.actor.id, name: ctx.actor.name },
        level: ctx.actor.role.replace(/^agent_/, ""),
        accessEndsAt: ctx.accessEndsAt?.toISOString() ?? null,
        [tenantNoun]: ctx.tenant,
        dashboardUrl: ctx.url(paths.tenant(ctx.tenant.slug)),
        permissions: actions.filter((action) => can(ctx.actor, action)),
        serverTime: new Date().toISOString(),
        ...(await options.whoami?.(ctx)),
      }),
    }),
    defineTool({
      name: "get_activity",
      title: "Get activity",
      description:
        "What people and other agents did, newest first, optionally only since a timestamp. Pass the returned latestAt as 'since' next time to see only new events (the boundary event repeats).",
      input: listActivity.schema,
      readOnly: true,
      run: async (ctx, input) => {
        const found = await listActivity(ctx, input);
        return { events: found, latestAt: found[0]?.createdAt.toISOString() ?? input.since ?? null };
      },
    }),
    defineTool({
      name: "create_subagent",
      title: "Create sub-agent",
      description: `Issue a ${name} key of its own for a sub-agent you run (a worker you spawn, a specialist you delegate to), so its work is attributed to it and people see it under you. A sub-agent can also share your credential and name itself with the ${product().headerPrefix}-Agent-Name header, or pass actingAs on any tool call. The key is shown once: hand it to the sub-agent's MCP connection and never put it in chat. One level deep.`,
      input: createSubagent.schema,
      run: async (ctx, input) => {
        const { agent, token } = await createSubagent(ctx, input);
        return { subagent: agent, token, mcpUrl: ctx.url(paths.mcp(ctx.tenant.slug)), note: "Shown once. Configure the sub-agent with this key as its bearer token." };
      },
    }),
    defineTool({
      name: "register_webhook",
      title: "Register webhook",
      description: `Have ${name} call your HTTPS endpoint as soon as something you care about changes. Topics: ${events.topics.join(", ")}. ${watchable.length ? "You follow what you work on automatically; add more with watch. scope 'all' sends every change in the " + tenantNoun + " instead." : "You hear every change in your topics."} If your endpoint needs its own key, pass it in headers; they are stored encrypted and never shown again. If it needs one you do not hold, name it in needsHeaders and give your person the setupUrl you get back. One webhook per agent: registering again replaces it and rotates the secret. The secret is returned once; verify each request with it.`,
      input: registerWebhook.schema,
      run: async (ctx, input) => {
        const { webhook, secret, setupUrl } = await registerWebhook(ctx, input);
        return {
          webhook,
          secret,
          ...(setupUrl && { setupUrl }),
          verify: `Each request is a POST with JSON {type: "${id}.events", events: [...]} and a ${signatureHeader} header "t=<unix seconds>,v1=<hex>": v1 = HMAC-SHA256(secret, "<t>.<raw body>"). Reject it if v1 differs or t is over 5 minutes old; compare in constant time on the raw body. Answer 2xx quickly and de-duplicate by eventId. The payload is the event, not the object: read current state with the tools before acting.`,
        };
      },
    }),
    serviceTool({ name: "get_webhook", title: "Get webhook", description: "Your webhook: its status, delivery counts and the latest deliveries with their errors.", readOnly: true, service: getWebhook }),
    serviceTool({ name: "ping_webhook", title: "Ping webhook", description: "Send a signed test request to your webhook now and report what came back. Does not count toward failures.", service: pingWebhook }),
    serviceTool({ name: "delete_webhook", title: "Delete webhook", description: "Remove your webhook and anything still waiting to be sent to it.", destructive: true, service: deleteWebhook }),
    defineTool({
      name: "list_agents",
      title: "List agents",
      description: `Admin access only. The agents connected to this ${tenantNoun}: id, name, the level each acts at now, whether it can act now, how it signs in, when its access ends, and its parent if it is a sub-agent. Use it to find the agentId for revoke_agent.`,
      adminOnly: true,
      readOnly: true,
      input: Empty,
      run: async (ctx) => ({ agents: (await listAgents(ctx, {})).filter((agent) => !agent.revokedAt) }),
    }),
    serviceTool({
      name: "revoke_agent",
      title: "Revoke agent",
      description: `Admin access only. Cut off an agent in this ${tenantNoun}, and every sub-agent it runs; its past work stays attributed to it. You cannot revoke yourself.`,
      adminOnly: true,
      destructive: true,
      service: revokeAgent,
      key: "agent",
    }),
    serviceTool({
      name: "list_members",
      title: "List members",
      description: `Admin access only. The people in this ${tenantNoun}, by name and role. It has no emails or ids.`,
      adminOnly: true,
      readOnly: true,
      service: listMemberNames,
      key: "members",
    }),
  ];
  if (watchable.length) {
    tools.push(
      serviceTool({ name: "watch", title: "Watch", description: `Follow a ${watchable.join(", ")} so its changes reach your webhook.`, service: watch }),
      serviceTool({ name: "unwatch", title: "Unwatch", description: "Stop following an object.", service: unwatch }),
      serviceTool({ name: "list_watches", title: "List watches", description: "What you follow, with each object's title and why.", readOnly: true, service: listWatches, key: "watches" }),
    );
  }
  const excluded = new Set(options.exclude ?? []);
  return tools.filter((tool) => !excluded.has(tool.name));
}

