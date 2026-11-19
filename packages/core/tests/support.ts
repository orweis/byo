import path from "node:path";

import { createTestDb, type TestDb } from "../src/testing";
import * as schema from "./fixture/schema";

export const MIGRATIONS = path.resolve(import.meta.dirname, "fixture/drizzle");

/** The Notes fixture's database: the framework's tables plus `notes`, from its generated migrations. */
export const notesDb = (): Promise<TestDb> => createTestDb({ schema, migrationsFolder: MIGRATIONS });
