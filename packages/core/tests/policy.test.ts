import { describe, expect, it } from "vitest";

import { can, assertCan } from "../src/domain/policy";
import type { Actor, Ctx } from "../src/domain/context";
import { grantableLevels } from "../src/domain/agents";
import { lowerLevel, toMemberRole } from "../src/lib/permissions";

const actor = (role: Actor["role"]): Actor =>
  role === "system" ? { type: "system", id: "s", name: "System", role } : role.startsWith("agent_") ? { type: "agent", id: "a", name: "A", role: role as never } : { type: "user", id: "u", name: "U", role: role as never };

describe("policy", () => {
  it("keeps human decisions human", () => {
    expect(can(actor("member"), "note:publish")).toBe(true);
    for (const role of ["agent_read", "agent_write", "agent_admin"] as const) expect(can(actor(role), "note:publish")).toBe(false);
  });

  it("lets read agents read only", () => {
    expect(can(actor("agent_read"), "notes:read")).toBe(true);
    expect(can(actor("agent_read"), "note:write")).toBe(false);
  });

  it("gives the system actor only what the matrix says", () => {
    expect(can(actor("system"), "notes:read")).toBe(false);
  });

  it("explains a refusal with the product's message", () => {
    const ctx = { actor: actor("agent_write") } as Ctx;
    expect(() => assertCan(ctx, "note:publish")).toThrow("Only a person can publish a note.");
    expect(() => assertCan(ctx, "member:manage")).toThrow("Only notebook owners and admins can manage members.");
  });

  it("offers Admin only to roles that manage agents", () => {
    expect(grantableLevels("owner")).toEqual(["read", "write", "admin"]);
    expect(grantableLevels("member")).toEqual(["read", "write"]);
  });

  it("reads Better Auth's role lists as the strongest role", () => {
    expect(toMemberRole("member,admin")).toBe("admin");
    expect(toMemberRole(null)).toBe("member");
    expect(lowerLevel("admin", "write")).toBe("write");
  });
});
