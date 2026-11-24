import type { DatabaseSync } from "node:sqlite";
import { money } from "@marketflow/money";
import type { Order, OrderListing, OrderQuote, OrderRepository } from "@marketflow/orders";
import { StorageError } from "./errors.js";
import { inTransaction } from "./transaction.js";

interface RawMoney {
  amount: number;
  currency: string;
}

interface RawQuote extends Omit<OrderQuote, "lines" | "subtotal" | "discountTotal" | "shipping" | "taxTotal" | "total" | "appliedPromotions"> {
  lines: Array<{ sku: string; qty: number; gross: RawMoney; discount: RawMoney; net: RawMoney; tax: RawMoney }>;
  subtotal: RawMoney;
  discountTotal: RawMoney;
  shipping: RawMoney;
  taxTotal: RawMoney;
  total: RawMoney;
  appliedPromotions: Array<{ id: string; name: string; discount: RawMoney }>;
}

type RawOrder = Omit<Order, "lines" | "quote" | "paidAmount" | "refundDue" | "history"> & {
  quote?: RawQuote | null;
  lines: Array<{ sku: string; qty: number; unitPrice: RawMoney }>;
  paidAmount: RawMoney | null;
  refundDue: RawMoney | null;
  history: Array<{ from: Order["state"] | null; to: Order["state"]; at: string }>;
};

const toMoney = (m: RawMoney | null) => (m ? money(m.amount, m.currency) : null);
const m = (x: RawMoney) => money(x.amount, x.currency);

function reviveQuote(q: RawQuote): OrderQuote {
  return {
    ...q,
    lines: q.lines.map((l) => ({ ...l, gross: m(l.gross), discount: m(l.discount), net: m(l.net), tax: m(l.tax) })),
    subtotal: m(q.subtotal),
    discountTotal: m(q.discountTotal),
    shipping: m(q.shipping),
    taxTotal: m(q.taxTotal),
    total: m(q.total),
    appliedPromotions: q.appliedPromotions.map((p) => ({ ...p, discount: m(p.discount) })),
  };
}

/** Rebuilds an Order from stored JSON, restoring Dates and re-validating every Money value. */
function revive(body: string): Order {
  const raw = JSON.parse(body) as RawOrder;
  return {
    ...raw,
    customerId: raw.customerId ?? null,
    quote: raw.quote ? reviveQuote(raw.quote) : null,
    lines: raw.lines.map((l) => ({ ...l, unitPrice: money(l.unitPrice.amount, l.unitPrice.currency) })),
    paidAmount: toMoney(raw.paidAmount),
    refundDue: toMoney(raw.refundDue),
    history: raw.history.map((h) => ({ ...h, at: new Date(h.at) })),
  };
}

/**
 * Stores each order as one row. Saves are guarded by the order's version: a save that is not newer
 * than what is stored is a lost update waiting to happen, so it is refused.
 */
export class SqliteOrderRepository implements OrderRepository, OrderListing {
  private readonly selectBody;
  private readonly selectVersion;
  private readonly upsert;
  private readonly byCustomer;
  private readonly everything;

  constructor(private readonly db: DatabaseSync) {
    this.selectBody = db.prepare("SELECT body FROM orders WHERE id = ?");
    this.selectVersion = db.prepare("SELECT version FROM orders WHERE id = ?");
    this.upsert = db.prepare(
      `INSERT INTO orders (id, state, version, body, customer_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET state = excluded.state, version = excluded.version,
         body = excluded.body, customer_id = excluded.customer_id`,
    );
    this.byCustomer = db.prepare("SELECT body FROM orders WHERE customer_id = ? ORDER BY rowid DESC LIMIT ? OFFSET ?");
    this.everything = db.prepare("SELECT body FROM orders ORDER BY rowid DESC LIMIT ? OFFSET ?");
  }

  async get(id: string): Promise<Order | undefined> {
    const row = this.selectBody.get(id) as { body: string } | undefined;
    return row ? revive(row.body) : undefined;
  }

  async save(order: Order): Promise<void> {
    inTransaction(this.db, () => {
      const row = this.selectVersion.get(order.id) as { version: number } | undefined;
      if (row && Number(row.version) >= order.version) {
        throw new StorageError("STALE_WRITE", `order ${order.id} is at version ${row.version}; cannot save version ${order.version}`);
      }
      this.upsert.run(order.id, order.state, order.version, JSON.stringify(order), order.customerId, order.history[0]?.at.toISOString() ?? null);
    });
  }

  async listByCustomer(customerId: string, limit: number, offset: number): Promise<Order[]> {
    return (this.byCustomer.all(customerId, limit, offset) as { body: string }[]).map((r) => revive(r.body));
  }

  async listAll(limit: number, offset: number): Promise<Order[]> {
    return (this.everything.all(limit, offset) as { body: string }[]).map((r) => revive(r.body));
  }

  /** Orders newest first, optionally narrowed to one customer and/or one state. */
  async search(filter: { customerId?: string; state?: string; limit: number; offset: number }): Promise<Order[]> {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter.customerId !== undefined) {
      where.push("customer_id = ?");
      args.push(filter.customerId);
    }
    if (filter.state !== undefined) {
      where.push("state = ?");
      args.push(filter.state);
    }
    const sql = `SELECT body FROM orders ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY rowid DESC LIMIT ? OFFSET ?`;
    return (this.db.prepare(sql).all(...args, filter.limit, filter.offset) as { body: string }[]).map((r) => revive(r.body));
  }
}
