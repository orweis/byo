import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { nameConflicts } from "../src/lib/oauth-consent";
import { cronAuthorizedWith } from "../src/next/cron";
import { formToInput } from "../src/next/forms";
import { withinRateLimit } from "../src/rate-limit";
import { blobKey, blobStore, tenantKeyPrefix } from "../src/storage/blobs";
import { seedWorkspace, type TestDb } from "../src/testing";
import { notesDb } from "./support";

let test: TestDb;
beforeAll(async () => {
  test = await notesDb();
});
afterAll(() => test.close());

describe("cron routes", () => {
  it("take only the secret, and refuse every deployment that has none", () => {
    expect(cronAuthorizedWith("Bearer s3cret", "s3cret", "production")).toBe(true);
    for (const header of [null, "Bearer wrong", "s3cret", ""]) expect(cronAuthorizedWith(header, "s3cret", "production")).toBe(false);
    for (const env of ["production", "preview", "development"]) expect(cronAuthorizedWith(null, undefined, env)).toBe(false);
    expect(cronAuthorizedWith(null, undefined, undefined)).toBe(true);
  });
});

describe("the shared rate limit", () => {
  it("counts a window per key, and starts over when it ends", async () => {
    const limit = { window: 60, max: 2 };
    const at = Date.now();
    const tries = [at, at, at, at + 61_000].map((now) => () => withinRateLimit(test.db, "k", limit, now));
    const results: boolean[] = [];
    for (const attempt of tries) results.push(await attempt());
    expect(results).toEqual([true, true, false, true]);
    expect(await withinRateLimit(test.db, "other", limit, at)).toBe(true);
  });
});

describe("a tenant's files", () => {
  it("are deleted by its prefix, and only its", async () => {
    const ws = await seedWorkspace(test.db);
    const store = blobStore(ws.human);
    const bytes = new Uint8Array([1]);
    // An underscore is a LIKE wildcard: it must match itself only.
    const [mine, near] = ["a_b", "axb"].map((id) => blobKey(id, "documents", "d", 1)) as [string, string];
    await store.put(mine, bytes, "text/plain");
    await store.put(near, bytes, "text/plain");
    await store.deletePrefix(tenantKeyPrefix("a_b"));
    expect(await store.get(mine)).toBeNull();
    expect(await store.get(near)).toEqual(bytes);
  });
});

describe("forms", () => {
  it("read objects from JSON, through whatever a field is wrapped in", () => {
    const schema = z.object({
      steps: z.object({ a: z.number() }).optional(),
      headers: z.record(z.string(), z.string()).default({}).superRefine(() => undefined),
      tags: z.array(z.string()).transform((tags) => tags.length),
      broken: z.object({}).optional(),
    });
    const form = new FormData();
    form.set("steps", '{"a":1}');
    form.set("headers", '{"X":"1"}');
    form.set("tags", "one, two");
    form.set("broken", "{");
    expect(formToInput(form, schema)).toEqual({ steps: { a: 1 }, headers: { X: "1" }, tags: ["one", "two"], broken: "{" });
  });
});

describe("the approval dialog's names", () => {
  it("say which agent a typed name would renew, and whose sub-agent goes by it", () => {
    const agents = [
      { name: "Laptop", subagents: ["Research  bot"] },
      { name: "Desk", subagents: [] },
    ];
    expect(nameConflicts(agents, " Desk ").agent?.name).toBe("Desk");
    expect(nameConflicts(agents, "desk").agent).toBeUndefined();
    expect(nameConflicts(agents, "research bot").parentsOf.map((agent) => agent.name)).toEqual(["Laptop"]);
    expect(nameConflicts(agents, " ")).toEqual({ agent: undefined, parentsOf: [] });
  });
});
