import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createSubagent } from "../src/domain/agents";
import { approveAgent } from "../src/domain/agents";
import { coreTools } from "../src/mcp/core-tools";
import { createMcpEndpoint, type ToolCallReport } from "../src/mcp/handler";
import { loadSkills } from "../src/mcp/skills";
import { defineTool } from "../src/mcp/tool";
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

describe("what a product adds to the endpoint", () => {
  const endpoint = (extra: Partial<Parameters<typeof createMcpEndpoint>[0]>) =>
    createMcpEndpoint({ getDb: () => test.db, verifyOAuthToken: async () => null, tools: [...coreTools(), ...NOTE_TOOLS], instructions: "", ...extra });

  it("hears each call, the agent's first among them, and never fails one", async () => {
    const calls: (ToolCallReport & { agent: string })[] = [];
    const client = await connectMcpClient(
      endpoint({
        onToolCall: (ctx, call) => {
          calls.push({ ...call, agent: ctx.actor.name });
          throw new Error("a listener's failure is its own");
        },
      }),
      ws.scout.token,
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await client.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
    await client.callTool({ name: "watch", arguments: { entityType: "note", entityId: "n_none" } });
    vi.restoreAllMocks();
    expect(calls).toEqual([
      { agent: "Scout", tool: "whoami", isError: false, milestone: "first_ever" },
      { agent: "Scout", tool: "watch", isError: true, milestone: null },
    ]);
    await client.close();
  });

  it("offers a tool that needs an action only to those who hold it", async () => {
    const tool = defineTool({ name: "publish", title: "Publish", description: "Publish", input: z.object({}), needs: "note:publish", run: async () => ({ ok: true }) });
    const client = await connectMcpClient(endpoint({ tools: [tool, ...NOTE_TOOLS] }), ws.scout.token);
    expect((await client.listTools()).tools.map((one) => one.name)).toEqual(["create_note", "list_notes"]);
    await client.close();
  });

  it("serves skills from a folder, counted when loaded", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "byo-skills-"));
    await mkdir(path.join(root, "notes-drafting"));
    await writeFile(path.join(root, "notes-drafting", "SKILL.md"), "---\nname: notes-drafting\ndescription: How to draft a note\n---\n# Drafting\n");
    const calls: string[] = [];
    const client = await connectMcpClient(endpoint({ skills: () => loadSkills(root), onToolCall: (_ctx, call) => void calls.push(call.tool) }), ws.scout.token);
    const uri = "skill://notes-drafting/SKILL.md";
    expect((await client.listResources()).resources).toMatchObject([{ uri, name: "notes-drafting", description: "How to draft a note" }]);
    expect((await client.readResource({ uri })).contents[0]).toMatchObject({ text: expect.stringContaining("# Drafting") });
    expect(calls).toEqual(["skill:notes-drafting"]);
    await client.close();
    await rm(root, { recursive: true });
  });

  it("stays up without its skills when they cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = await connectMcpClient(endpoint({ skills: () => loadSkills("/nowhere") }), ws.scout.token);
    expect((await client.listTools()).tools.length).toBeGreaterThan(5);
    vi.restoreAllMocks();
    await client.close();
  });
});
