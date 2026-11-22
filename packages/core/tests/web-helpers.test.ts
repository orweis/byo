import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pingDatabase } from "../src/db/raw";
import { byoBoundaries, DATABASE_MODULES } from "../src/eslint.mjs";
import { isTenantSlug, lastTenantCookie, lastTenantCookieName } from "../src/lib/last-tenant";
import { product } from "../src/product";
import { healthRoute } from "../src/next/routes";
import type { TestDb } from "../src/testing";
import { notesDb } from "./support";

let test: TestDb;
beforeAll(async () => {
  test = await notesDb();
});
afterAll(() => test.close());

describe("health", () => {
  it("pings a live database and reports a dead one without throwing", async () => {
    expect(await pingDatabase(test.db)).toBe(true);
    const dead = { execute: () => Promise.reject(new Error("down")) } as unknown as typeof test.db;
    expect(await pingDatabase(dead)).toBe(false);
    expect((await healthRoute(() => dead)()).status).toBe(503);
    expect((await healthRoute(() => test.db)()).status).toBe(200);
  });
});

describe("the last tenant opened", () => {
  it("is a product-scoped cookie holding only a slug", () => {
    expect(lastTenantCookieName(product().id, product().tenantNoun)).toBe("notes-notebook");
    expect(lastTenantCookieName("phean", "workspace")).toBe("phean-workspace");
    expect(lastTenantCookie("notes-notebook", "acme", true)).toBe("notes-notebook=acme; Path=/; Max-Age=31536000; SameSite=Lax; Secure");
    expect(isTenantSlug("acme-2")).toBe(true);
    expect(isTenantSlug("../admin")).toBe(false);
    expect(isTenantSlug(undefined)).toBe(false);
  });

  it("defaults the app's way in and the tenant list", () => {
    expect(product().paths.app).toBe("/w");
    expect(product().paths.tenants).toBe("/notebooks");
  });
});

describe("the database boundary lint rules", () => {
  it("forbid the database in pages, components and lib, and server code in lib", () => {
    const [ui, lib] = byoBoundaries();
    expect(ui!.files).toEqual(["src/app/**", "src/components/**"]);
    const uiPatterns = (ui!.rules["no-restricted-imports"] as [string, { patterns: { group: string[] }[] }])[1].patterns;
    expect(uiPatterns[0]!.group).toEqual(expect.arrayContaining(["drizzle-orm", "@byo/core/db"]));
    const libPatterns = (lib!.rules["no-restricted-imports"] as [string, { patterns: { group: string[] }[] }])[1].patterns;
    expect(libPatterns[1]!.group).toContain("@byo/core/domain");
    expect(DATABASE_MODULES).toContain("pg");
  });
});
