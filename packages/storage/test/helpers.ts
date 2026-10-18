import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { openDatabase } from "../src/index.js";

/** A database file in a temp folder that is deleted after each test. */
export function useTempDb() {
  const dirs: string[] = [];
  const opened: DatabaseSync[] = [];
  afterEach(() => {
    for (const db of opened.splice(0)) {
      try {
        db.close();
      } catch {
        // already closed by the test
      }
    }
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  return {
    path(): string {
      const dir = mkdtempSync(join(tmpdir(), "marketflow-"));
      dirs.push(dir);
      return join(dir, "test.db");
    },
    open(path: string): DatabaseSync {
      const db = openDatabase(path);
      opened.push(db);
      return db;
    },
  };
}
