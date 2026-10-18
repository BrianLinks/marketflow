import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrations.js";

/**
 * Opens (and migrates) a database. Pass a file path for real use, or leave it out for a private
 * in-memory database. Several connections to the same file can write safely: each write takes the
 * lock first and waits up to five seconds for another writer to finish.
 */
export function openDatabase(path = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  return db;
}
