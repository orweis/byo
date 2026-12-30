import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { authenticateAgentToken, createSubagent, resolveNamedSubagent, revokeAgent, agentContext, approveAgent, approveAgentThen, canExtend, extendAgent, issueOwnKey, createAgent, DEFAULT_MAX_SUBAGENTS, assertCanTransferClaims, findReconnectableAgent, listOwnAgents, noteToolCall, resolveOAuthAgent, listAgents, systemAgentContext } from "../src/domain/agents";
import { longerLifetimes } from "../src/lib/agents";
import { product } from "../src/product";
import { agents, events, member } from "../src/schema";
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

  it("detected ones can be given a key of their own, and stay the same agent", async () => {
    const parent = (await authenticateAgentToken(test.db, ws.scout.token))!;
    const id = (await resolveNamedSubagent(test.db, parent, "Scheduler"))!.agent.id;
    await expect(issueOwnKey(ws.scout.ctx, { agentId: id })).rejects.toMatchObject({ code: "forbidden" });
    const other = await seedWorkspace(test.db);
    await expect(issueOwnKey(other.human, { agentId: id })).rejects.toMatchObject({ code: "not_found" });

    const { agent, token } = await issueOwnKey(ws.human, { agentId: id });
    expect(agent).toMatchObject({ id, parentAgentId: ws.scout.agentId, sharesParentKey: false });
    const own = (await authenticateAgentToken(test.db, token))!;
    expect(own.agent).toMatchObject({ id, name: "Scheduler" });
    // Its parent still reaches it by name, and it cannot become its parent by naming it.
    expect((await resolveNamedSubagent(test.db, parent, "scheduler"))?.agent.id).toBe(id);
    expect((await resolveNamedSubagent(test.db, own, "Scout"))?.agent.id).toBe(id);
    await expect(issueOwnKey(ws.human, { agentId: id })).rejects.toMatchObject({ code: "conflict" });
    await revokeAgent(ws.human, { agentId: id });
    expect(await authenticateAgentToken(test.db, token)).toBeNull();
    await expect(issueOwnKey(ws.human, { agentId: id })).rejects.toMatchObject({ code: "not_found" });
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

describe("reconnecting", () => {
  const terms = { level: "write", lifetimeDays: 30 } as const;

  it("renews the chosen agent by id, whatever client asks, and refuses anyone else's", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Laptop", ...terms, oauthClientId: "old-client" });
    await createSubagent(agentContext(test.db, (await resolveOAuthAgent(test.db, agent.id))!), { name: "Helper" });
    const again = await approveAgentThen(ws.human, { agentId: agent.id, ...terms, oauthClientId: "new-client" }, async () => "code");
    expect(again).toMatchObject({ renewed: true, issued: "code", agent: { id: agent.id, name: "Laptop", oauthClientId: "new-client" } });
    expect(await listOwnAgents(ws.human)).toMatchObject([{ id: agent.id, expired: false, subagents: ["Helper"], openClaims: 0 }]);

    const person = await seedUser(test.db, "Kim");
    await addMember(test.db, ws.tenant, person, "admin");
    const kim = asUser(test.db, ws.tenant, person, "admin");
    expect(await findReconnectableAgent(kim, agent.id)).toBeNull();
    await expect(approveAgentThen(kim, { agentId: agent.id, ...terms, oauthClientId: "x" }, async () => "code")).rejects.toMatchObject({ code: "not_found" });
    // A fixed key's agent is not reconnected through OAuth.
    expect(await findReconnectableAgent(ws.human, ws.scout.agentId)).toBeNull();
  });

  it("lets a person hand one agent's work to another, never an agent", async () => {
    const one = (await approveAgent(ws.human, { name: "One", ...terms, oauthClientId: "c" })).agent.id;
    const two = (await approveAgent(ws.human, { name: "Two", ...terms, oauthClientId: "c" })).agent.id;
    expect((await assertCanTransferClaims(ws.human, one, two)).to.name).toBe("Two");
    await expect(assertCanTransferClaims(ws.scout.ctx, one, two)).rejects.toMatchObject({ code: "forbidden" });
    const person = await seedUser(test.db, "Lou");
    await addMember(test.db, ws.tenant, person, "member");
    await expect(assertCanTransferClaims(asUser(test.db, ws.tenant, person, "member"), one, two)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("extending access", () => {
  const terms = { level: "write", lifetimeDays: 7, oauthClientId: "c" } as const;
  const DAY = 24 * 60 * 60 * 1000;
  const join = async (name: string, role: "admin" | "member") => {
    const person = await seedUser(test.db, name);
    await addMember(test.db, ws.tenant, person, role);
    return { person, ctx: asUser(test.db, ws.tenant, person, role) };
  };

  it("moves the end and leaves the connection alone", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Laptop", ...terms });
    const before = Date.now();
    const extended = await extendAgent(ws.human, { agentId: agent.id, lifetimeDays: 90 });
    expect(extended).toMatchObject({ id: agent.id, accessLevel: "write", oauthClientId: "c", tokensNotBefore: null });
    expect(extended.accessExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 90 * DAY);
    expect(extended.accessExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 90 * DAY);
    // A token issued before the extension still works.
    expect(await resolveOAuthAgent(test.db, agent.id, { issuedAt: before / 1000, clientId: "c" })).not.toBeNull();
    const logged = await test.db.select().from(events).where(eq(events.entityId, agent.id));
    expect(logged.at(-1)).toMatchObject({ action: "agent.renewed", data: { lifetimeDays: 90, extended: true } });
  });

  it("brings back an agent whose access ended, and its sub-agents", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Laptop", ...terms });
    const { token } = await createSubagent(agentContext(test.db, (await resolveOAuthAgent(test.db, agent.id))!), { name: "Helper" });
    await test.db.update(agents).set({ accessExpiresAt: new Date(Date.now() - DAY) }).where(eq(agents.id, agent.id));
    expect(await authenticateAgentToken(test.db, token)).toBeNull();
    await extendAgent(ws.human, { agentId: agent.id, lifetimeDays: 1 });
    expect(await resolveOAuthAgent(test.db, agent.id)).not.toBeNull();
    expect(await authenticateAgentToken(test.db, token)).not.toBeNull();
  });

  it("never shortens access, and takes only the lifetimes an approval can have", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Laptop", ...terms, lifetimeDays: 90 });
    await expect(extendAgent(ws.human, { agentId: agent.id, lifetimeDays: 30 })).rejects.toMatchObject({ code: "invalid" });
    await expect(extendAgent(ws.human, { agentId: agent.id, lifetimeDays: 5000 as 365 })).rejects.toMatchObject({ code: "invalid" });
  });

  it("is for its approver and those who manage agents, never an agent", async () => {
    const mia = await join("Mia", "member");
    const lee = await join("Lee", "member");
    const kim = await join("Kim", "admin");
    const { agent } = await approveAgent(mia.ctx, { name: "Laptop", ...terms });
    const lead = (await approveAgent(ws.human, { name: "Lead", ...terms, level: "admin" })).agent;
    const admin = agentContext(test.db, (await resolveOAuthAgent(test.db, lead.id))!);
    for (const ctx of [lee.ctx, admin, agentContext(test.db, (await resolveOAuthAgent(test.db, agent.id))!)]) {
      expect(canExtend(ctx.actor, agent)).toBe(false);
      await expect(extendAgent(ctx, { agentId: agent.id, lifetimeDays: 30 })).rejects.toMatchObject({ code: "forbidden" });
    }
    await extendAgent(mia.ctx, { agentId: agent.id, lifetimeDays: 30 });
    await extendAgent(kim.ctx, { agentId: agent.id, lifetimeDays: 90 });
    // More time does not stand in for an approver who left.
    await test.db.delete(member).where(eq(member.userId, mia.person.id));
    await expect(extendAgent(kim.ctx, { agentId: agent.id, lifetimeDays: 365 })).rejects.toMatchObject({ code: "conflict" });
  });

  it("offers only the lifetimes that add time", () => {
    const now = Date.UTC(2026, 0, 1);
    expect(longerLifetimes(new Date(now + 7 * DAY - 60_000), now)).toEqual([30, 90, 365]);
    expect(longerLifetimes(new Date(now + 60_000), now)).toEqual([1, 7, 30, 90, 365]);
    expect(longerLifetimes(new Date(now + 365 * DAY), now)).toEqual([]);
    expect(longerLifetimes(null, now)).toEqual([]);
  });

  it("refuses keys, sub-agents, revoked agents and other tenants' agents", async () => {
    const { agent } = await approveAgent(ws.human, { name: "Laptop", ...terms });
    const { agent: sub } = await createAgent(ws.human, { name: "Helper", parentAgentId: agent.id });
    const other = await seedWorkspace(test.db);
    const extend = (ctx: typeof ws.human, agentId: string) => extendAgent(ctx, { agentId, lifetimeDays: 30 });
    await expect(extend(ws.human, ws.scout.agentId)).rejects.toMatchObject({ code: "invalid" });
    await expect(extend(ws.human, sub.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(extend(other.human, agent.id)).rejects.toMatchObject({ code: "not_found" });
    await revokeAgent(ws.human, { agentId: agent.id });
    await expect(extend(ws.human, agent.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the sub-agent limit", () => {
  it("is 20 unless the product sets another, for issued and detected ones alike", async () => {
    const config = product();
    const before = config.agents;
    const fill = (from: number, to: number) => Promise.all(Array.from({ length: to - from }, (_, i) => createSubagent(ws.scout.ctx, { name: `Worker ${from + i}` })));
    try {
      config.agents = undefined;
      await fill(0, DEFAULT_MAX_SUBAGENTS);
      await expect(createSubagent(ws.scout.ctx, { name: "Extra" })).rejects.toMatchObject({ code: "conflict" });
      config.agents = { maxSubagents: 22 };
      await createSubagent(ws.scout.ctx, { name: "Extra" });
      const principal = (await authenticateAgentToken(test.db, ws.scout.token))!;
      expect((await resolveNamedSubagent(test.db, principal, "Named"))?.agent.name).toBe("Named");
      // At the limit a new name acts as the agent itself.
      expect((await resolveNamedSubagent(test.db, principal, "One more"))?.agent.id).toBe(ws.scout.agentId);
    } finally {
      config.agents = before;
    }
  });
});

describe("the deployment's own agent", () => {
  it("is one row per key, unlisted, and cannot be revoked", async () => {
    const first = await systemAgentContext(ws.human, { key: "engine", name: "Engine", actAs: "Weekly run" });
    const again = await systemAgentContext(ws.human, { key: "engine", name: "Engine" });
    expect(first.actor).toMatchObject({ type: "agent", name: "Weekly run", role: "agent_write", system: true });
    expect(again.actor.id).toBe(first.actor.id);
    expect((await listAgents(ws.human, {})).map((agent) => agent.name).sort()).toEqual(["Closer", "Scout"]);
    await expect(revokeAgent(ws.human, { agentId: first.actor.id })).rejects.toMatchObject({ code: "not_found" });
    expect(await noteToolCall(first)).toBeNull();
  });
});
