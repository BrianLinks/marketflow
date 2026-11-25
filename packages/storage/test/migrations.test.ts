import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate, StorageError } from "../src/index.js";

const fresh = () => new DatabaseSync(":memory:");
const tables = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

describe("migrations", () => {
  it("creates the schema and records what was applied", () => {
    const db = fresh();
    expect(migrate(db)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(tables(db)).toEqual([
      "audit_log", "categories", "journal_lines", "journal_postings", "notification_dismissals", "orders", "outbox", "pricing_settings", "products", "promotion_usage", "purchase_orders",
      "reservations", "return_books", "return_requests", "schema_migrations", "settlement_records", "stock_entries", "users", "variants",
    ]);
    expect(db.prepare("SELECT id, name FROM schema_migrations ORDER BY id").all()).toEqual(MIGRATIONS.map((m) => ({ id: m.id, name: m.name })));
  });

  it("is safe to run again", () => {
    const db = fresh();
    migrate(db);
    expect(migrate(db)).toEqual([]);
  });

  it("applies only the new migrations later on", () => {
    const db = fresh();
    migrate(db);
    const id = MIGRATIONS.length + 1;
    const next = [...MIGRATIONS, { id, name: "add notes", sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY)" }];
    expect(migrate(db, next)).toEqual([id]);
    expect(tables(db)).toContain("notes");
  });

  it("a failing migration rolls back completely and is not recorded", () => {
    const db = fresh();
    migrate(db);
    const broken = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: "broken", sql: "CREATE TABLE half_done (x INTEGER); THIS IS NOT SQL;" }];
    expect(() => migrate(db, broken)).toThrow();
    expect(tables(db)).not.toContain("half_done");
    expect(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual({ n: MIGRATIONS.length });
  });

  it("refuses a database from a newer version of the code", () => {
    const db = fresh();
    migrate(db);
    db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (999, 'future', 'x')").run();
    expect(() => migrate(db)).toThrow(/does not know/);
  });

  it("rejects duplicate or out-of-order migration ids", () => {
    const m = (id: number) => ({ id, name: `m${id}`, sql: "SELECT 1" });
    expect(() => migrate(fresh(), [m(1), m(1)])).toThrow(StorageError);
    expect(() => migrate(fresh(), [m(2), m(1)])).toThrow(StorageError);
  });
});
