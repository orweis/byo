import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./tests/fixture/schema.ts",
  out: "./tests/fixture/drizzle",
});
