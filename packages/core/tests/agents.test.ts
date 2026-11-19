import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { authenticateAgentToken, createSubagent, resolveNamedSubagent, revokeAgent, agentContext, approveAgent, resolveOAuthAgent, listAgents } from "../src/domain/agents";
import { member } from "../src/schema";
import { addMember, asUser, seedUser, seedWorkspace, type SeededTenant, type TestDb } from "../src/testing";
import { notesDb } from "./support";

let test: TestDb;
let ws: SeededTenant;
beforeAll(async () => {
  test = await notesDb();
});
afterAll(() => test.close());
beforeEach(async () => {
  ws = await seedWorkspace(test.db);
});

describe("fixed keys", () => {
  it("carry the product's prefix and resolve to their agent and tenant", async () => {
    expect(ws.scout.token.startsWith("nts_")).toBe(true);
    const principal = await authenticateAgentToken(test.db, ws.scout.token);
    expect(principal?.agent.name).toBe("Scout");
    expect(principal?.tenant.id).toBe(ws.tenant.id);
    expect(principal?.agent.level).toBe("write");
  });

  it("stop working the moment they are revoked", async () => {
    await revokeAgent(ws.human, { agentId: ws.scout.agentId });
    expect(await authenticateAgentToken(test.db, ws.scout.token)).toBeNull();
  });

  it("refuse other products' prefixes and unknown keys", async () => {
    expect(await authenticateAgentToken(test.db, ws.scout.token.replace("nts_", "phn_"))).toBeNull();
    expect(await authenticateAgentToken(test.db, "nts_nope")).toBeNull();
  });
});

describe("sub-agents", () => {
  it("issue their own key and die with their parent", async () => {
    const { agent, token } = await createSubagent(ws.scout.ctx, { name: "Researcher", purpose: "Reads sources" });
    expect(agent.parentAgentId).toBe(ws.scout.agentId);
    expect(await authenticateAgentToken(test.db, token)).not.toBeNull();
    await revokeAgent(ws.human, { agentId: ws.scout.agentId });
    expect(await authenticateAgentToken(test.db, token)).toBeNull();
  });

  it("are detected by name on the parent's key, one row per name", async () => {
    const principal = (await authenticateAgentToken(test.db, ws.scout.token))!;
    const first = await resolveNamedSubagent(test.db, principal, "Worker 1");
    const again = await resolveNamedSubagent(test.db, principal, "worker 1");
    expect(first?.agent.name).toBe("Worker 1");
    expect(again?.agent.id).toBe(first?.agent.id);
    const listed = await listAgents(ws.human, {});
    expect(listed.find((agent) => agent.id === first!.agent.id)?.sharesParentKey).toBe(true);
  });

  it("cannot revoke their parent", async () => {
    const { agent } = await createSubagent(ws.scout.ctx, { name: "Helper" });
    const principal = (await authenticateAgentToken(test.db, (await createSubagent(ws.scout.ctx, { name: "Other" })).token))!;
    await expect(revokeAgent(agentContext(test.db, principal), { agentId: ws.scout.agentId })).rejects.toThrow();
    expect(agent.name).toBe("Helper");
  });
});

describe("OAuth approvals", () => {
  it("make one agent per person and name, renewed on approving again", async () => {
    const first = await approveAgent(ws.human, { name: "Cursor", level: "read", lifetimeDays: 7, oauthClientId: "client-a" });
    const again = await approveAgent(ws.human, { name: "Cursor", level: "write", lifetimeDays: 30, oauthClientId: "client-a" });
    expect(again.renewed).toBe(true);
    expect(again.agent.id).toBe(first.agent.id);
    expect((await resolveOAuthAgent(test.db, first.agent.id))?.agent.level).toBe("write");
  });

  it("end when the approver leaves the tenant", async () => {
    const person = await seedUser(test.db, "Mo");
    await addMember(test.db, ws.tenant, person, "member");
    const { agent } = await approveAgent(asUser(test.db, ws.tenant, person, "member"), { name: "Claude", level: "write", lifetimeDays: 30, oauthClientId: "client-b" });
    expect(await resolveOAuthAgent(test.db, agent.id)).not.toBeNull();
    await test.db.delete(member).where(eq(member.userId, person.id));
    expect(await resolveOAuthAgent(test.db, agent.id)).toBeNull();
  });

  it("cap a member's grant at Write", async () => {
    const person = await seedUser(test.db, "Lee");
    await addMember(test.db, ws.tenant, person, "member");
    await expect(approveAgent(asUser(test.db, ws.tenant, person, "member"), { name: "Bot", level: "admin", lifetimeDays: 1, oauthClientId: "c" })).rejects.toThrow(/cannot grant Admin/);
  });
});
