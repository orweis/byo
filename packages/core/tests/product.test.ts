import { afterAll, describe, expect, it } from "vitest";

import { defineProduct, product } from "../src/product";
import { CORE_ACTIONS } from "../src/lib/permissions";
import { NOTES } from "./fixture/product";

const base = { ...NOTES, paths: {} } as Parameters<typeof defineProduct>[0];

describe("defineProduct", () => {
  afterAll(() => {
    defineProduct({ ...NOTES, paths: {} } as Parameters<typeof defineProduct>[0]);
  });

  it("derives the product's headers and paths", () => {
    expect(product().signatureHeader).toBe("Notes-Signature");
    expect(product().agentNameHeader).toBe("notes-agent-name");
    expect(product().paths.mcp()).toBe("/mcp");
    expect(product().paths.mcp("acme")).toBe("/mcp/w/acme");
  });

  it("reads environment variables under the product's prefix", () => {
    process.env.NOTES_SOMETHING = "yes";
    expect(product().env("SOMETHING")).toBe("yes");
    delete process.env.NOTES_SOMETHING;
  });

  it("refuses a matrix that misses a framework action", () => {
    expect(() => defineProduct({ ...base, actions: base.actions.filter((action) => action !== CORE_ACTIONS[0]) })).toThrow(/must include "agent:connect"/);
  });

  it("refuses a role holding an unknown action", () => {
    expect(() => defineProduct({ ...base, permissions: { ...base.permissions, member: ["note:frobnicate"] } })).toThrow(/unknown action "note:frobnicate"/);
  });

  it("refuses a malformed key prefix", () => {
    expect(() => defineProduct({ ...base, tokenPrefix: "NTS" })).toThrow(/tokenPrefix/);
  });
});
