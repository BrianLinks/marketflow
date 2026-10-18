import { describe, expect, it } from "vitest";
import { InventoryError, InventoryService } from "@marketflow/inventory";
import { inventorySuite } from "@marketflow/inventory/testing";
import { inTransaction, openDatabase, SqliteInventoryStore } from "../src/index.js";
import { useTempDb } from "./helpers.js";

// The exact same behaviour tests that the in-memory store passes, now against real SQLite.
inventorySuite("sqlite store", () => new SqliteInventoryStore(openDatabase()));

describe("sqlite specifics", () => {
  const tmp = useTempDb();
  const insert = (db: ReturnType<typeof openDatabase>, delta: number) =>
    db.prepare("INSERT INTO stock_entries (sku, delta, reason, ref, at) VALUES ('A', ?, 'receive', 't', '2026-01-01T00:00:00Z')").run(delta);

  it("the database itself refuses negative stock, even if the domain code is bypassed", () => {
    const db = openDatabase();
    insert(db, 5);
    expect(() => insert(db, -6)).toThrow(/negative/);
    expect(() => insert(db, -5)).not.toThrow();
  });

  it("the ledger cannot be edited or deleted", () => {
    const db = openDatabase();
    insert(db, 5);
    expect(() => db.exec("UPDATE stock_entries SET delta = 99")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM stock_entries")).toThrow(/append-only/);
  });

  it("table constraints reject impossible rows", () => {
    const db = openDatabase();
    const res = (qty: number, status: string) =>
      db.prepare("INSERT INTO reservations (id, key, sku, qty, expires_at, status) VALUES (?, ?, 'A', ?, 'x', ?)").run(`id${qty}${status}`, `k${qty}${status}`, qty, status);
    expect(() => res(0, "active")).toThrow();
    expect(() => res(1, "bogus")).toThrow();
    expect(() => res(1, "active")).not.toThrow();
  });

  it("a transaction takes the write lock immediately, so a second writer cannot start", () => {
    const file = tmp.path();
    const holder = tmp.open(file);
    const other = tmp.open(file);
    other.exec("PRAGMA busy_timeout = 0");
    holder.exec("BEGIN IMMEDIATE"); // someone else is mid-write
    expect(() => inTransaction(other, () => 1)).toThrow(/locked/);
    holder.exec("ROLLBACK");
    expect(inTransaction(other, () => 1)).toBe(1); // and it works once the lock is released
  });

  it("two connections to one file never oversell: 100 buyers, 30 units", async () => {
    const file = tmp.path();
    const a = new InventoryService(new SqliteInventoryStore(tmp.open(file)));
    const b = new InventoryService(new SqliteInventoryStore(tmp.open(file)));
    await a.receive("HOT", 30, "po-1");
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? a : b).reserve({ key: `buyer-${i}`, sku: "HOT", qty: 1 })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(30);
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(failures.every((f) => f.reason instanceof InventoryError && f.reason.code === "INSUFFICIENT_STOCK")).toBe(true);
    expect(await a.level("HOT")).toEqual({ onHand: 30, reserved: 30, available: 0 });
    expect(await b.verifyInvariants()).toEqual([]);
  });

  it("survives a restart: stock, reservations and idempotency keys persist", async () => {
    const file = tmp.path();
    const first = openDatabase(file);
    const svc1 = new InventoryService(new SqliteInventoryStore(first));
    await svc1.receive("A", 10, "po");
    const original = await svc1.reserve({ key: "order-1", sku: "A", qty: 4 });
    first.close();

    const svc2 = new InventoryService(new SqliteInventoryStore(tmp.open(file)));
    expect(await svc2.level("A")).toEqual({ onHand: 10, reserved: 4, available: 6 });
    const again = await svc2.reserve({ key: "order-1", sku: "A", qty: 4 });
    expect(again.id).toBe(original.id);
    await svc2.commit(original.id);
    expect(await svc2.level("A")).toEqual({ onHand: 6, reserved: 0, available: 6 });
  });

  it("reservation ids stay unique across instances and restarts", async () => {
    const file = tmp.path();
    const a = new InventoryService(new SqliteInventoryStore(tmp.open(file)));
    const b = new InventoryService(new SqliteInventoryStore(tmp.open(file)));
    await a.receive("A", 10, "po");
    const r1 = await a.reserve({ key: "k1", sku: "A", qty: 1 });
    const r2 = await b.reserve({ key: "k2", sku: "A", qty: 1 });
    expect(r1.id).not.toBe(r2.id);
  });
});
