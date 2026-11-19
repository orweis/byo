import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedWorkspace, type TestDb } from "../src/testing";
import { createNote, listNotes, publishNote } from "./fixture/notes";
import { notesDb } from "./support";

let test: TestDb;
beforeAll(async () => {
  test = await notesDb();
});
afterAll(() => test.close());

describe("tenant isolation", () => {
  it("keeps every read and write inside the actor's tenant", async () => {
    const acme = await seedWorkspace(test.db, { name: "Acme" });
    const globex = await seedWorkspace(test.db, { name: "Globex" });
    const secret = await createNote(acme.human, { title: "Acme only" });

    expect(await listNotes(globex.scout.ctx, {})).toEqual([]);
    await expect(publishNote(globex.human, { noteId: secret.id })).rejects.toThrow(/No note/);
    await expect(createNote(globex.scout.ctx, { title: "Child", parentId: secret.id })).rejects.toThrow(/No note/);
  });

  it("enforces the agent-proposes, human-disposes rule in the service", async () => {
    const ws = await seedWorkspace(test.db);
    const draft = await createNote(ws.scout.ctx, { title: "Draft" });
    await expect(publishNote(ws.scout.ctx, { noteId: draft.id })).rejects.toThrow(/Only a person can publish/);
  });
});
