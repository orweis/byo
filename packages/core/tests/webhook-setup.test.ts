import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSubagent } from "../src/domain/agents";
import { inTransaction, onCommit } from "../src/domain/context";
import { listActivity } from "../src/domain/events";
import { configureWebhook, getWebhook, pingWith, registerWebhook, webhookAgent } from "../src/domain/webhooks";
import { watches } from "../src/schema";
import { addMember, asUser, seedUser, seedWorkspace, type SeededTenant, type TestDb } from "../src/testing";
import { dispatchDue } from "../src/webhooks/dispatch";
import { routineText } from "../src/webhooks/routines";
import { verifySignature } from "../src/webhooks/signing";
import { createNote, nudge, publishNote } from "./fixture/notes";
import { notesDb } from "./support";

let test: TestDb;
let ws: SeededTenant;
beforeAll(async () => {
  process.env.NOTES_WEBHOOK_ALLOW_PRIVATE = "1";
  test = await notesDb();
});
afterAll(() => test.close());
beforeEach(async () => {
  ws = await seedWorkspace(test.db);
});

interface Received {
  headers: Record<string, string>;
  body: string;
  payload: { type: string; events: { action: string; reasons: string[]; forAgents?: { id: string; name: string }[] }[] };
}

/** Sends everything due, and returns what this test's endpoint got. */
async function deliver(): Promise<Received[]> {
  const got: (Received & { slug: string })[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(init.body as string);
    got.push({ headers: init.headers as Record<string, string>, body: init.body as string, payload, slug: payload.notebook.slug });
    return new Response("ok");
  }) as unknown as typeof globalThis.fetch;
  await dispatchDue(test.db, { fetch, resolve: async () => ["127.0.0.1"], allowPrivate: true, baseUrl: "https://notes.test", budgetMs: 5_000 });
  return got.filter((one) => one.slug === ws.tenant.slug);
}

const HOOK = "https://scout.example/hook";
const setup = () => ({ agentId: ws.scout.agentId, url: HOOK, topics: ["notes"] });

describe("a webhook whose key the agent does not hold", () => {
  it("waits for a person to fill it in, then sends what queued", async () => {
    const { webhook, setupUrl } = await registerWebhook(ws.scout.ctx, { url: HOOK, needsHeaders: ["Authorization"] });
    expect(webhook.missingHeaderNames).toEqual(["Authorization"]);
    expect(setupUrl).toMatch(new RegExp(`/w/${ws.tenant.slug}/agents/${ws.scout.agentId}/webhook$`));
    const note = await createNote(ws.scout.ctx, { title: "Plan" });
    await publishNote(ws.human, { noteId: note.id });
    expect(await deliver()).toEqual([]);

    // Saving without the value leaves it waiting; the rest is saved.
    const partial = await configureWebhook(ws.human, { ...setup(), headers: { Authorization: null } });
    expect(partial.webhook.missingHeaderNames).toEqual(["Authorization"]);
    expect(await deliver()).toEqual([]);

    const done = await configureWebhook(ws.human, { ...setup(), headers: { authorization: "Bearer k" } });
    expect(done).toMatchObject({ created: false, webhook: { missingHeaderNames: [], headerNames: ["authorization"] } });
    const [sent] = await deliver();
    expect(sent!.headers.authorization).toBe("Bearer k");
    expect(sent!.payload.events.map((event) => event.action)).toEqual(["note.published"]);
  });

  it("keeps what is still missing when the agent registers again, unless it says otherwise", async () => {
    await registerWebhook(ws.scout.ctx, { url: HOOK, needsHeaders: ["X-Key"] });
    expect((await registerWebhook(ws.scout.ctx, { url: HOOK })).webhook.missingHeaderNames).toEqual(["X-Key"]);
    expect((await registerWebhook(ws.scout.ctx, { url: HOOK, headers: { "x-key": "v" } })).webhook.missingHeaderNames).toEqual([]);
    await expect(registerWebhook(ws.scout.ctx, { url: HOOK, needsHeaders: ["Notes-Signature"] })).rejects.toThrow(/sets "Notes-Signature" itself/);
  });
});

describe("a person setting up an agent's webhook", () => {
  it("adds one, with a secret shown once, and tests it", async () => {
    const added = await configureWebhook(ws.human, setup());
    expect(added.created).toBe(true);
    let sent: { headers: Record<string, string>; body: string } | undefined;
    const fetch = (async (_url: string, init: RequestInit) => {
      sent = { headers: init.headers as Record<string, string>, body: init.body as string };
      return new Response("ok");
    }) as unknown as typeof globalThis.fetch;
    const result = await pingWith(ws.human, { fetch, resolve: async () => ["127.0.0.1"], allowPrivate: true }, { agentId: ws.scout.agentId });
    expect(result.ok).toBe(true);
    expect(JSON.parse(sent!.body)).toMatchObject({ type: "notes.ping", agent: { name: "Scout" } });
    expect(verifySignature(added.secret!, sent!.body, sent!.headers["Notes-Signature"]!)).toBe(true);
  });

  it("keeps stored header values it leaves blank, drops the ones it leaves out, and never shows one", async () => {
    await configureWebhook(ws.human, { ...setup(), headers: { "X-One": "1", "X-Two": "2" } });
    const saved = await configureWebhook(ws.human, { ...setup(), headers: { "X-One": null } });
    expect(saved.secret).toBeUndefined();
    expect(saved.webhook.headerNames).toEqual(["X-One"]);
    await expect(configureWebhook(ws.human, { ...setup(), headers: { "X-New": null } })).rejects.toThrow(/Give a value for "X-New"/);
    expect(JSON.stringify([saved, await getWebhook(ws.human, { agentId: ws.scout.agentId }), await listActivity(ws.human, {})])).not.toMatch(/ciphertext/i);
    await expect(configureWebhook(ws.human, { ...setup(), secret: "own", signingSecret: "short" })).rejects.toThrow(/at least 16/);
  });

  it("may be the agent's approver or an admin, and no one else", async () => {
    const member = await seedUser(test.db, "Mo");
    await addMember(test.db, ws.tenant, member, "member");
    await expect(webhookAgent(asUser(test.db, ws.tenant, member, "member"), { agentId: ws.scout.agentId })).rejects.toMatchObject({ code: "forbidden" });
    await expect(configureWebhook(ws.closer.ctx, setup())).rejects.toThrow(/register_webhook/);
    const other = await seedWorkspace(test.db, { name: "Other" });
    await expect(configureWebhook(other.human, setup())).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("events for one agent", () => {
  it("reach it whatever its topics, and stay out of everyone's activity", async () => {
    await registerWebhook(ws.scout.ctx, { url: HOOK, topics: ["decisions"] });
    await registerWebhook(ws.closer.ctx, { url: "https://closer.example/hook", scope: "all" });
    await nudge(ws.human, { toAgentId: ws.scout.agentId });
    const sent = await deliver();
    expect(sent.map((one) => one.payload.events[0])).toMatchObject([{ action: "note.nudged", reasons: ["nudged_you"] }]);
    expect(sent[0]!.payload.events[0]).not.toHaveProperty("forAgents");
    expect((await listActivity(ws.human, {})).map((event) => event.action)).not.toContain("note.nudged");
  });

  it("reach the agent it works for too, naming it", async () => {
    const { agent } = await createSubagent(ws.scout.ctx, { name: "Researcher" });
    await registerWebhook(ws.scout.ctx, { url: HOOK });
    await nudge(ws.human, { toAgentId: agent.id });
    const [sent] = await deliver();
    expect(sent!.payload.events[0]).toMatchObject({ reasons: ["nudged_you"], forAgents: [{ id: agent.id, name: "Researcher" }] });
  });

  it("follow a sub-agent's sticky watch up to its parent, but never on the sub-agent's own act", async () => {
    const { agent } = await createSubagent(ws.scout.ctx, { name: "Reviewer" });
    await registerWebhook(ws.scout.ctx, { url: HOOK, topics: ["decisions"] });
    const note = await createNote(ws.closer.ctx, { title: "Under review" });
    await test.db.insert(watches).values({ tenantId: ws.tenant.id, agentId: agent.id, entityType: "note", entityId: note.id, reason: "review" });
    const acting = { ...ws.scout.ctx, actor: { type: "agent", id: agent.id, name: "Reviewer", role: "agent_write" } } as const;
    await nudge(acting, { toAgentId: agent.id });
    expect(await deliver()).toEqual([]);
    await publishNote(ws.human, { noteId: note.id });
    const [sent] = await deliver();
    expect(sent!.payload.events[0]).toMatchObject({ reasons: ["review_you_asked_for"], forAgents: [{ name: "Reviewer" }] });
    expect(await test.db.select().from(watches).where(eq(watches.agentId, agent.id))).toHaveLength(1);
  });

  it("carry the product's note into a routine's text", () => {
    const text = routineText(JSON.stringify({ type: "notes.events", events: [{ action: "note.nudged", summary: "Dana is waiting", data: { again: true } }] }));
    expect(text).toContain("Someone is still waiting on you.\n- AGAIN: Dana is waiting");
  });
});

describe("work queued for after the commit", () => {
  it("is dropped with the savepoint it was queued in", async () => {
    const ran: string[] = [];
    await inTransaction(ws.human, async (tx) => {
      onCommit(tx, () => void ran.push("outer"));
      await inTransaction(tx, async (inner) => onCommit(inner, () => void ran.push("kept")));
      await inTransaction(tx, async (inner) => {
        onCommit(inner, () => void ran.push("rolled back"));
        throw new Error("caught by the caller");
      }).catch(() => undefined);
      expect(ran).toEqual([]);
    });
    expect(ran).toEqual(["outer", "kept"]);
  });
});
