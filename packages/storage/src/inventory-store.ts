import type { DatabaseSync } from "node:sqlite";
import type { InventoryStore, InventoryTx, Reservation, ReservationStatus, StockEntry } from "@marketflow/inventory";
import { inTransaction } from "./transaction.js";

type Row = Record<string, unknown>;

const toEntry = (r: Row): StockEntry => ({
  seq: Number(r.seq),
  sku: String(r.sku),
  delta: Number(r.delta),
  reason: r.reason as StockEntry["reason"],
  ref: String(r.ref),
  at: new Date(String(r.at)),
});

const toReservation = (r: Row): Reservation => ({
  id: String(r.id),
  key: String(r.key),
  sku: String(r.sku),
  qty: Number(r.qty),
  expiresAt: new Date(String(r.expires_at)),
  status: r.status as ReservationStatus,
});

/** InventoryStore backed by SQLite. Every transaction is real, serialised and rolled back on error. */
export class SqliteInventoryStore implements InventoryStore {
  private readonly tx: InventoryTx;

  constructor(private readonly db: DatabaseSync) {
    const insertEntry = db.prepare("INSERT INTO stock_entries (sku, delta, reason, ref, at) VALUES (?, ?, ?, ?, ?)");
    const allEntries = db.prepare("SELECT * FROM stock_entries ORDER BY seq");
    const entriesFor = db.prepare("SELECT * FROM stock_entries WHERE sku = ? ORDER BY seq");
    const sumFor = db.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM stock_entries WHERE sku = ?");
    const allReservations = db.prepare("SELECT * FROM reservations ORDER BY rowid");
    const byId = db.prepare("SELECT * FROM reservations WHERE id = ?");
    const byKey = db.prepare("SELECT * FROM reservations WHERE key = ?");
    const upsert = db.prepare(
      `INSERT INTO reservations (id, key, sku, qty, expires_at, status) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET status = excluded.status, expires_at = excluded.expires_at`,
    );

    this.tx = {
      append: (e) => {
        const info = insertEntry.run(e.sku, e.delta, e.reason, e.ref, e.at.toISOString());
        return { ...e, seq: Number(info.lastInsertRowid) };
      },
      entries: (sku) => (sku === undefined ? allEntries.all() : entriesFor.all(sku)).map(toEntry),
      onHand: (sku) => Number((sumFor.get(sku) as Row).n),
      reservations: () => allReservations.all().map(toReservation),
      getReservation: (id) => {
        const row = byId.get(id);
        return row ? toReservation(row) : undefined;
      },
      findByKey: (key) => {
        const row = byKey.get(key);
        return row ? toReservation(row) : undefined;
      },
      putReservation: (r) => {
        upsert.run(r.id, r.key, r.sku, r.qty, r.expiresAt.toISOString(), r.status);
      },
    };
  }

  transaction<T>(fn: (tx: InventoryTx) => T): Promise<T> {
    try {
      return Promise.resolve(inTransaction(this.db, () => fn(this.tx)));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
