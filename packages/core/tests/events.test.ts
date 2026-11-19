import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { listActivity } from "../src/domain/events";
import { listWatches, registerWebhook, watch } from "../src/domain/webhooks";
import { webhookDeliveries } from "../src/schema";
import { seedWorkspace, type SeededTenant, type TestDb } from "../src/testing";
import { dispatchDue } from "../src/webhooks/dispatch";
import { verifySignature } from "../src/webhooks/signing";
import { createNote, publishNote } from "./fixture/notes";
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

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function recorder() {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as string });
    return new Response("ok", { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { sent, deps: { fetch, resolve: async () => ["127.0.0.1"], allowPrivate: true, baseUrl: "https://notes.test", budgetMs: 5_000 } };
}

describe("the activity log", () => {
  it("records who did what, newest first", async () => {
    await createNote(ws.scout.ctx, { title: "First" });
    await createNote(ws.human, { title: "Second" });
    const activity = (await listActivity(ws.closer.ctx, {})).filter((event) => event.entityType === "note");
    expect(activity.map((event) => [event.actorName, event.summary])).toEqual([
      ["Dana", 'drafted "Second"'],
      ["Scout", 'drafted "First"'],
    ]);
  });
});

describe("watches and webhooks", () => {
  it("make an agent follow what it works on", async () => {
    const note = await createNote(ws.scout.ctx, { title: "Plan" });
    const watching = await listWatches(ws.scout.ctx, {});
    expect(watching).toMatchObject([{ entityType: "note", entityId: note.id, title: "Plan", reason: "auto" }]);
  });

  it("refuse to watch what is not in the tenant", async () => {
    const other = await seedWorkspace(test.db, { name: "Other" });
    const theirs = await createNote(other.human, { title: "Private" });
    await expect(watch(ws.scout.ctx, { entityType: "note", entityId: theirs.id })).rejects.toThrow(/No note/);
    await expect(watch(ws.scout.ctx, { entityType: "task", entityId: "t_1" })).rejects.toThrow(/cannot watch "task"/);
  });

  it("deliver a person's decision to the agent that drafted it, signed, with the product's headers", async () => {
    const { secret } = await registerWebhook(ws.scout.ctx, { url: "https://scout.example/hook" });
    const note = await createNote(ws.scout.ctx, { title: "Launch post" });
    await publishNote(ws.human, { noteId: note.id });

    const { sent, deps } = recorder();
    const report = await dispatchDue(test.db, deps);
    expect(report.delivered).toBeGreaterThanOrEqual(1);
    // The database is shared by the file's tests, so pick this test's endpoint and tenant.
    const request = sent.find((one) => one.url === "https://scout.example/hook" && JSON.parse(one.body).notebook.slug === ws.tenant.slug);
    expect(verifySignature(secret, request!.body, request!.headers["Notes-Signature"]!)).toBe(true);
    expect(request!.headers["Notes-Webhook-Id"]).toMatch(/^wh_/);
    const payload = JSON.parse(request!.body);
    expect(payload.type).toBe("notes.events");
    expect(payload.notebook.slug).toBe(ws.tenant.slug);
    // Scout's own draft is not echoed back; the person's publish is, for two reasons.
    expect(payload.events).toHaveLength(1);
    expect(payload.events[0]).toMatchObject({ action: "note.published", url: `https://notes.test/w/${ws.tenant.slug}/notes/${note.id}` });
    expect(payload.events[0].reasons.sort()).toEqual(["drafted_by_you", "watching:note"]);
  });

  it("route children of a watched note with the product's related reason", async () => {
    await registerWebhook(ws.scout.ctx, { url: "https://scout.example/hook" });
    const parent = await createNote(ws.scout.ctx, { title: "Parent" });
    await createNote(ws.closer.ctx, { title: "Child", parentId: parent.id });
    const rows = await test.db.select().from(webhookDeliveries);
    expect(rows.find((row) => row.reasons.includes("under_watched_note"))).toBeTruthy();
  });

  it("send scope all listeners everything in their topics", async () => {
    await registerWebhook(ws.closer.ctx, { url: "https://closer.example/hook", scope: "all", topics: ["notes"] });
    await createNote(ws.human, { title: "Anything" });
    const { sent, deps } = recorder();
    await dispatchDue(test.db, deps);
    const mine = sent.find((one) => one.url === "https://closer.example/hook" && JSON.parse(one.body).notebook.slug === ws.tenant.slug);
    expect(JSON.parse(mine!.body).events[0].reasons).toEqual(["workspace"]);
  });

  it("refuse unknown topics", async () => {
    await expect(registerWebhook(ws.scout.ctx, { url: "https://scout.example/hook", topics: ["tasks"] })).rejects.toThrow(/Unknown topic "tasks"/);
  });
});
