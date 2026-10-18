import type { DatabaseSync } from "node:sqlite";
import { StorageError } from "./errors.js";

/**
 * Runs `fn` inside one SQLite transaction. BEGIN IMMEDIATE takes the write lock up front,
 * so two writers can never both read the same stock and then both write it. Any error rolls
 * everything back. The callback must be synchronous: awaiting inside would hold the lock open.
 */
export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
      throw new StorageError("ASYNC_TRANSACTION", "transaction callback must be synchronous");
    }
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite already rolled the transaction back on its own.
    }
    throw error;
  }
}
