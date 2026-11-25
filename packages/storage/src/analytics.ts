import type { DatabaseSync } from "node:sqlite";

/** A half-open time range: `from` is included, `to` is not. */
export interface Range {
  readonly from: Date;
  readonly to: Date;
}

export interface DailySales {
  readonly day: string; // YYYY-MM-DD, UTC
  readonly net: number; // cash in minus cash refunded, in minor units
  readonly orders: number;
}

export interface PromotionStats {
  readonly paidOrders: number;
  readonly revenue: number;
  readonly promoOrders: number;
  readonly promoRevenue: number;
  readonly discounts: number;
  readonly cartsCreated: number;
  readonly cartsPaid: number;
}

export interface StockRow {
  readonly sku: string;
  readonly productName: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly onHand: number;
  readonly reserved: number;
  readonly sold: number;
  readonly onOrder: number;
}

export interface CustomerRow {
  readonly id: string;
  readonly joinedAt: Date;
  readonly paidOrders: number;
  readonly lastPaidAt: Date | null;
}

export interface CustomerSummary {
  readonly id: string;
  readonly email: string;
  readonly joinedAt: Date;
  readonly paidOrders: number;
  readonly lastPaidAt: Date | null;
  /** Cash taken from this customer minus cash refunded to them, in minor units. */
  readonly spend: number;
}

export interface CustomerFilter {
  readonly currency: string;
  /** Part of an email address; matched without regard to case. Wildcard characters are taken literally. */
  readonly search?: string;
  readonly minPaid?: number;
  readonly maxPaid?: number;
  readonly id?: string;
  readonly sort: "recent" | "spend" | "orders" | "name";
  readonly limit: number;
  readonly offset: number;
}

export interface PromotionImpact {
  /** Orders that paid with the promotion and still stand (not cancelled or fully returned). */
  readonly orders: number;
  readonly discount: number;
}

type Row = Record<string, unknown>;
const iso = (d: Date) => d.toISOString();
const num = (v: unknown) => Number(v ?? 0);

/**
 * Read-only questions the dashboard asks. Everything is derived from the same records the shop
 * runs on (the journal, orders, stock ledger), so the numbers cannot drift from the books.
 * Amounts are in minor units and times are UTC.
 */
export class SqliteAnalytics {
  private readonly stmts;

  constructor(private readonly db: DatabaseSync) {
    this.stmts = {
      net: db.prepare(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n
         FROM journal_lines l JOIN journal_postings p ON p.seq = l.posting_seq
         WHERE l.account = 'cash' AND p.currency = ? AND p.at >= ? AND p.at < ?`,
      ),
      daily: db.prepare(
        `SELECT substr(p.at, 1, 10) AS day, SUM(l.debit - l.credit) AS net,
                SUM(CASE WHEN p.kind = 'sale' THEN 1 ELSE 0 END) AS orders
         FROM journal_lines l JOIN journal_postings p ON p.seq = l.posting_seq
         WHERE l.account = 'cash' AND p.currency = ? AND p.at >= ? AND p.at < ?
         GROUP BY day ORDER BY day`,
      ),
      states: db.prepare("SELECT state, COUNT(*) AS n FROM orders GROUP BY state"),
      createdBetween: db.prepare("SELECT COUNT(*) AS n FROM orders WHERE created_at >= ? AND created_at < ?"),
      products: db.prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(json_extract(body, '$.active') = 1), 0) AS live FROM products`,
      ),
      variants: db.prepare(
        `SELECT COUNT(*) AS n FROM variants v JOIN products p ON p.id = v.product_id WHERE json_extract(p.body, '$.active') = 1`,
      ),
      promo: db.prepare(
        `SELECT COUNT(*) AS paid, COALESCE(SUM(s.cash), 0) AS revenue,
                COALESCE(SUM(CASE WHEN json_array_length(json_extract(o.body, '$.quote.appliedPromotions')) > 0 THEN 1 ELSE 0 END), 0) AS promo_orders,
                COALESCE(SUM(CASE WHEN json_array_length(json_extract(o.body, '$.quote.appliedPromotions')) > 0 THEN s.cash ELSE 0 END), 0) AS promo_revenue,
                COALESCE(SUM(json_extract(o.body, '$.quote.discountTotal.amount')), 0) AS discounts
         FROM (SELECT p.order_id AS order_id, SUM(l.debit) AS cash
               FROM journal_postings p JOIN journal_lines l ON l.posting_seq = p.seq AND l.account = 'cash'
               WHERE p.kind = 'sale' AND p.currency = ? AND p.at >= ? AND p.at < ?
               GROUP BY p.order_id) s
         JOIN orders o ON o.id = s.order_id`,
      ),
      conversion: db.prepare(
        `SELECT COUNT(*) AS created,
                COALESCE(SUM(EXISTS (SELECT 1 FROM journal_postings j WHERE j.ref = 'sale:' || o.id)), 0) AS paid
         FROM orders o WHERE o.created_at >= ? AND o.created_at < ?`,
      ),
      stock: db.prepare(
        `SELECT v.sku AS sku, json_extract(p.body, '$.name') AS name, v.body AS vbody,
                COALESCE((SELECT SUM(e.delta) FROM stock_entries e WHERE e.sku = v.sku), 0) AS on_hand,
                COALESCE((SELECT SUM(r.qty) FROM reservations r WHERE r.sku = v.sku AND r.status = 'active' AND r.expires_at > ?), 0) AS reserved,
                COALESCE((SELECT -SUM(e.delta) FROM stock_entries e WHERE e.sku = v.sku AND e.reason = 'commit' AND e.at >= ? AND e.at < ?), 0) AS sold,
                COALESCE((SELECT SUM(po.qty) FROM purchase_orders po WHERE po.sku = v.sku AND po.status = 'ordered'), 0) AS on_order
         FROM variants v JOIN products p ON p.id = v.product_id
         WHERE json_extract(p.body, '$.active') = 1
         ORDER BY v.rowid`,
      ),
      customers: db.prepare(
        `SELECT u.id AS id, u.created_at AS joined, COALESCE(s.paid, 0) AS paid, s.last_at AS last_at
         FROM users u
         LEFT JOIN (SELECT o.customer_id AS cid, COUNT(*) AS paid, MAX(p.at) AS last_at
                    FROM orders o JOIN journal_postings p ON p.ref = 'sale:' || o.id
                    GROUP BY o.customer_id) s ON s.cid = u.id
         WHERE u.role = 'customer'`,
      ),
    };
  }

  /** Cash in minus cash refunded over the range. */
  async netSales(range: Range, currency: string): Promise<number> {
    return num((this.stmts.net.get(currency, iso(range.from), iso(range.to)) as Row).n);
  }

  /** One entry per day that had cash movement, oldest first. Days with none are simply absent. */
  async dailySales(range: Range, currency: string): Promise<DailySales[]> {
    return this.stmts.daily
      .all(currency, iso(range.from), iso(range.to))
      .map((r) => ({ day: String(r.day), net: num(r.net), orders: num(r.orders) }));
  }

  async orderCountsByState(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const r of this.stmts.states.all()) out[String(r.state)] = num(r.n);
    return out;
  }

  async ordersCreated(range: Range): Promise<number> {
    return num((this.stmts.createdBetween.get(iso(range.from), iso(range.to)) as Row).n);
  }

  async catalogCounts(): Promise<{ products: number; liveProducts: number; liveVariants: number }> {
    const p = this.stmts.products.get() as Row;
    return { products: num(p.total), liveProducts: num(p.live), liveVariants: num((this.stmts.variants.get() as Row).n) };
  }

  /** How the orders paid in the range used promotions, and how many carts became paid orders. */
  async promotionStats(range: Range, currency: string): Promise<PromotionStats> {
    const p = this.stmts.promo.get(currency, iso(range.from), iso(range.to)) as Row;
    const c = this.stmts.conversion.get(iso(range.from), iso(range.to)) as Row;
    return {
      paidOrders: num(p.paid),
      revenue: num(p.revenue),
      promoOrders: num(p.promo_orders),
      promoRevenue: num(p.promo_revenue),
      discounts: num(p.discounts),
      cartsCreated: num(c.created),
      cartsPaid: num(c.paid),
    };
  }

  /** Stock position per live SKU, with units sold in the look-back range, to compute days of cover. */
  async stockPosition(now: Date, lookback: Range): Promise<StockRow[]> {
    return this.stmts.stock.all(iso(now), iso(lookback.from), iso(lookback.to)).map((r) => {
      const variant = JSON.parse(String(r.vbody)) as { attributes?: Record<string, string> };
      return {
        sku: String(r.sku),
        productName: String(r.name),
        attributes: variant.attributes ?? {},
        onHand: num(r.on_hand),
        reserved: num(r.reserved),
        sold: num(r.sold),
        onOrder: num(r.on_order),
      };
    });
  }

  async customers(): Promise<CustomerRow[]> {
    return this.stmts.customers.all().map((r) => ({
      id: String(r.id),
      joinedAt: new Date(String(r.joined)),
      paidOrders: num(r.paid),
      lastPaidAt: r.last_at ? new Date(String(r.last_at)) : null,
    }));
  }

  /**
   * Customers with what they have bought and spent, filtered and paged. Spend is cash in minus cash refunded,
   * taken from the same journal as the sales figures, so the two always agree.
   */
  async customerSummaries(f: CustomerFilter): Promise<{ rows: CustomerSummary[]; total: number }> {
    const where: string[] = ["u.role = 'customer'"];
    const args: Array<string | number> = [f.currency];
    if (f.id !== undefined) {
      where.push("u.id = ?");
      args.push(f.id);
    }
    if (f.search) {
      where.push("lower(u.email) LIKE ? ESCAPE '\\'");
      args.push(`%${f.search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    if (f.minPaid !== undefined) {
      where.push("COALESCE(s.paid, 0) >= ?");
      args.push(f.minPaid);
    }
    if (f.maxPaid !== undefined) {
      where.push("COALESCE(s.paid, 0) <= ?");
      args.push(f.maxPaid);
    }
    const order = {
      recent: "u.created_at DESC, u.rowid DESC",
      spend: "COALESCE(s.spend, 0) DESC, u.rowid ASC",
      orders: "COALESCE(s.paid, 0) DESC, COALESCE(s.spend, 0) DESC, u.rowid ASC",
      name: "lower(u.email) ASC, u.rowid ASC",
    }[f.sort];
    const from = `FROM users u
      LEFT JOIN (
        SELECT o.customer_id AS cid,
               COUNT(DISTINCT CASE WHEN p.kind = 'sale' THEN p.order_id END) AS paid,
               MAX(CASE WHEN p.kind = 'sale' THEN p.at END) AS last_at,
               SUM(l.debit - l.credit) AS spend
        FROM orders o
        JOIN journal_postings p ON p.order_id = o.id AND p.currency = ?
        JOIN journal_lines l ON l.posting_seq = p.seq AND l.account = 'cash'
        GROUP BY o.customer_id
      ) s ON s.cid = u.id
      WHERE ${where.join(" AND ")}`;
    const rows = this.db
      .prepare(`SELECT u.id AS id, u.email AS email, u.created_at AS joined, COALESCE(s.paid, 0) AS paid, s.last_at AS last_at, COALESCE(s.spend, 0) AS spend ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, f.limit, f.offset) as Row[];
    const total = num((this.db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args) as Row).n);
    return {
      total,
      rows: rows.map((r) => ({
        id: String(r.id),
        email: String(r.email),
        joinedAt: new Date(String(r.joined)),
        paidOrders: num(r.paid),
        lastPaidAt: r.last_at ? new Date(String(r.last_at)) : null,
        spend: num(r.spend),
      })),
    };
  }

  /** For each promotion: the orders that paid with it and still stand, and the discount they received. */
  async promotionImpact(currency: string): Promise<Record<string, PromotionImpact>> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(j.value, '$.id') AS promo_id, COUNT(*) AS orders,
                COALESCE(SUM(json_extract(j.value, '$.discount.amount')), 0) AS discount
         FROM orders o
         JOIN journal_postings p ON p.ref = 'sale:' || o.id AND p.currency = ?
         JOIN json_each(o.body, '$.quote.appliedPromotions') j
         WHERE o.state IN ('paid', 'fulfilled')
         GROUP BY json_extract(j.value, '$.id')`,
      )
      .all(currency) as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.promo_id), { orders: num(r.orders), discount: num(r.discount) }]));
  }

  /** How many live orders currently hold a use of each promotion. */
  async promotionClaims(): Promise<Record<string, number>> {
    const rows = this.db.prepare("SELECT promotion_id AS id, COUNT(*) AS n FROM promotion_usage GROUP BY promotion_id").all() as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.id), num(r.n)]));
  }

  /** Paid orders still waiting to be shipped, oldest first, with the moment each was paid. */
  async unshippedOrders(currency: string, limit = 1000): Promise<Array<{ id: string; paidAt: Date }>> {
    const rows = this.db
      .prepare(
        `SELECT o.id AS id, MIN(p.at) AS paid_at
         FROM orders o JOIN journal_postings p ON p.ref = 'sale:' || o.id AND p.currency = ?
         WHERE o.state = 'paid'
         GROUP BY o.id ORDER BY paid_at ASC, o.rowid ASC LIMIT ?`,
      )
      .all(currency, limit) as Row[];
    return rows.map((r) => ({ id: String(r.id), paidAt: new Date(String(r.paid_at)) }));
  }
}
