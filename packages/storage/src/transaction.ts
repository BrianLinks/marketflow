import type { DatabaseSync } from "node:sqlite";
import { StorageError } from "./errors.js";

/**
 * Runs `fn` inside one SQLite transaction. BEGIN IMMEDIATE takes the write lock up front,
 * so two writers can never both read the same stock and then both write it. Any error rolls
 * everything back. The callback must be synchronous: awaiting inside would hold the lock open.
 * Calls nest: an inner call simply joins the outer transaction.
 */
const open = new WeakSet<DatabaseSync>();

export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  // Already inside one on this connection: join it. The outermost call commits or rolls back for everyone.
  if (open.has(db)) return fn();
  db.exec("BEGIN IMMEDIATE");
  open.add(db);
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
  } finally {
    open.delete(db);
  }
}
