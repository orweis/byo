import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSubagent } from "../src/domain/agents";
import { approveAgent } from "../src/domain/agents";
import { coreTools } from "../src/mcp/core-tools";
import { createMcpEndpoint } from "../src/mcp/handler";
import { connectMcpClient, dataOf, seedWorkspace, textOf, TEST_ORIGIN, type SeededTenant, type TestDb } from "../src/testing";
import { NOTE_TOOLS } from "./fixture/notes";
import { notesDb } from "./support";

let test: TestDb;
let ws: SeededTenant;
let handler: (request: Request) => Promise<Response>;

beforeAll(async () => {
  process.env.NOTES_APP_URL = TEST_ORIGIN;
  test = await notesDb();
  handler = createMcpEndpoint({
    getDb: () => test.db,
    verifyOAuthToken: async () => null,
    tools: [...coreTools(), ...NOTE_TOOLS],
    instructions: "You are connected to Notes. Draft notes; people publish them.",
  });
});
afterAll(() => test.close());
beforeEach(async () => {
  ws = await seedWorkspace(test.db);
});

describe("the MCP endpoint", () => {
  it("answers 401 with the protected resource metadata when there is no credential", async () => {
    const response = await handler(new Request(`${TEST_ORIGIN}/mcp`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("serves core and product tools to a Write agent, and acts as it", async () => {
    const client = await connectMcpClient(handler, ws.scout.token);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["whoami", "get_activity", "register_webhook", "watch", "create_note", "list_notes"]));
    expect(names).not.toContain("revoke_agent");

    const me = dataOf<{ agent: { name: string }; notebook: { slug: string }; permissions: string[] }>(await client.callTool({ name: "whoami", arguments: {} }));
    expect(me.agent.name).toBe("Scout");
    expect(me.notebook.slug).toBe(ws.tenant.slug);
    expect(me.permissions).not.toContain("note:publish");

    const { note } = dataOf<{ note: { id: string; url: string } }>(await client.callTool({ name: "create_note", arguments: { title: "From MCP" } }));
    expect(note.url).toBe(`${TEST_ORIGIN}/w/${ws.tenant.slug}/notes/${note.id}`);
    await client.close();
  });

  it("lists only read-only tools to a Read agent", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Viewer", level: "read", lifetimeDays: 1, oauthClientId: "c" });
    const reader = createMcpEndpoint({
      getDb: () => test.db,
      verifyOAuthToken: async () => ({ agentId: agent.id, issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 3600, clientId: "c" }),
      tools: [...coreTools(), ...NOTE_TOOLS],
      instructions: "",
    });
    const client = await connectMcpClient(reader, "an-oauth-access-token");
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("list_notes");
    expect(names).not.toContain("create_note");
    await client.close();
  });

  it("files a call under a named sub-agent with actingAs", async () => {
    const client = await connectMcpClient(handler, ws.scout.token);
    const me = dataOf<{ agent: { name: string } }>(await client.callTool({ name: "whoami", arguments: { actingAs: "Grok research" } }));
    expect(me.agent.name).toBe("Grok research");
    await client.close();
  });

  it("files a whole connection under the product's agent-name header", async () => {
    await createSubagent(ws.scout.ctx, { name: "Indexer" });
    const client = await connectMcpClient(handler, ws.scout.token, { agentName: "Indexer" });
    expect(dataOf<{ agent: { name: string } }>(await client.callTool({ name: "whoami", arguments: {} })).agent.name).toBe("Indexer");
    await client.close();
  });

  it("refuses a key at another tenant's own URL", async () => {
    const other = await seedWorkspace(test.db, { name: "Other" });
    await expect(connectMcpClient(handler, ws.scout.token, { url: `${TEST_ORIGIN}/mcp/w/${other.tenant.slug}` })).rejects.toThrow();
    const own = await connectMcpClient(handler, ws.scout.token, { url: `${TEST_ORIGIN}/mcp/w/${ws.tenant.slug}` });
    await own.close();
  });

  it("reports a human-only action as a domain error the agent can act on", async () => {
    const client = await connectMcpClient(handler, ws.scout.token);
    const result = await client.callTool({ name: "delete_webhook", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("removed");
    await client.close();
  });
});
