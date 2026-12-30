import { describe, expect, it } from "vitest";

import { DEFAULT_LOCAL_DATABASE_URL, directDatabaseUrl } from "../src/db/url";

describe("directDatabaseUrl", () => {
  it("takes Neon's pooler out of the address and keeps the rest", () => {
    expect(directDatabaseUrl("postgresql://u:p%40ss@ep-cool-darkness-123456-pooler.us-east-2.aws.neon.tech/db?sslmode=require")).toBe(
      "postgresql://u:p%40ss@ep-cool-darkness-123456.us-east-2.aws.neon.tech/db?sslmode=require",
    );
  });

  it("leaves other databases alone", () => {
    for (const url of ["postgresql://u:p@ep-cool-darkness-123456.us-east-2.aws.neon.tech/db", "postgres://u:p@my-pooler.example.com/db", DEFAULT_LOCAL_DATABASE_URL, "pglite:memory"]) {
      expect(directDatabaseUrl(url)).toBe(url);
    }
  });
});
