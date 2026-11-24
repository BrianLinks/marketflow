import { KeyedMutex } from "@marketflow/concurrency";
import { Journal, type JournalLine, type JournalPort } from "./journal.js";
import { calculateRefund } from "./refund-calc.js";
import { type ReconciliationReport, reconcile } from "./reconcile.js";
import { SettlementLog, type SettlementPort } from "./settlement.js";
import { InMemoryReturnStore, type OrderBooks, type ReturnStore } from "./store.js";
import {
  DEFAULT_POLICY,
  type PaidOrder,
  type RefundBreakdown,
  RefundError,
  type RefundPolicy,
  type ReturnItem,
  type ReturnRecord,
} from "./types.js";

/** Where resellable returns go back on the shelf. The reference is unique per return line, so repeats must be harmless. */
export interface RestockPort {
  receive(sku: string, qty: number, ref: string): Promise<unknown>;
}

export interface ReturnServiceDeps {
  readonly journal?: JournalPort;
  readonly settlements?: SettlementPort;
  readonly store?: ReturnStore;
  readonly restock?: RestockPort;
  readonly policy?: Partial<RefundPolicy>;
  /**
   * Whether this service reports captured sales to the settlement log itself (true, the default, for
   * a self-contained setup) or the payment provider already does (false), which makes reconciliation a real cross-check.
   */
  readonly settleSales?: boolean;
  readonly clock?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);

function refundLines(b: RefundBreakdown): JournalLine[] {
  const lineGoods = sum(b.lines.map((l) => l.goods));
  const lines: JournalLine[] = [
    { account: "refunds", debit: lineGoods, credit: 0 },
    { account: "shipping_refunds", debit: b.shipping?.goods ?? 0, credit: 0 },
    { account: "tax_payable", debit: b.taxTotal, credit: 0 },
    { account: "cash", debit: 0, credit: b.netRefund },
    { account: "restocking_fees", debit: 0, credit: b.restockingFee },
  ];
  return lines.filter((l) => l.debit > 0 || l.credit > 0);
}

/**
 * Returns, refunds and the books. Every command is idempotent by key, durably: the key and its
 * result are saved in the same all-or-nothing write as the money movements, so a repeat after a
 * crash or restart gets the original answer and never refunds twice. Commands on one order run one at a time.
 */
export class ReturnService {
  readonly journal: JournalPort;
  readonly settlements: SettlementPort;
  private readonly store: ReturnStore;
  private readonly restock: RestockPort | undefined;
  private readonly policy: RefundPolicy;
  private readonly settleSales: boolean;
  private readonly clock: () => Date;
  private readonly mutex = new KeyedMutex();

  constructor(deps: ReturnServiceDeps = {}) {
    this.journal = deps.journal ?? new Journal();
    this.settlements = deps.settlements ?? new SettlementLog();
    this.store = deps.store ?? new InMemoryReturnStore();
    this.restock = deps.restock;
    this.policy = { ...DEFAULT_POLICY, ...deps.policy };
    this.settleSales = deps.settleSales ?? true;
    this.clock = deps.clock ?? (() => new Date());
  }

  /** Books a captured payment: cash in, revenue and tax payable out. */
  recordSale(key: string, paid: PaidOrder): Promise<void> {
    return this.once(key, "sale", paid.orderId, paid, async (remember) => {
      if (this.store.getBooks(paid.orderId)) throw new RefundError("ALREADY_EXISTS", `order ${paid.orderId} already recorded`);
      if (paid.lines.length === 0) throw new RefundError("INVALID_INPUT", "order has no lines");
      const goods = sum(paid.lines.map((l) => (paid.taxInclusive ? l.net.amount - l.tax.amount : l.net.amount)));
      const shippingGoods = paid.taxInclusive ? paid.shipping.amount - paid.shippingTax.amount : paid.shipping.amount;
      const tax = sum(paid.lines.map((l) => l.tax.amount)) + paid.shippingTax.amount;
      if (goods + shippingGoods + tax !== paid.totalPaid.amount) {
        throw new RefundError("INVALID_INPUT", `lines add up to ${goods + shippingGoods + tax}, but totalPaid is ${paid.totalPaid.amount}`);
      }
      const at = this.clock();
      const ref = `sale:${paid.orderId}`;
      const lines: JournalLine[] = [
        { account: "cash", debit: paid.totalPaid.amount, credit: 0 },
        { account: "revenue", debit: 0, credit: goods },
        { account: "shipping_revenue", debit: 0, credit: shippingGoods },
        { account: "tax_payable", debit: 0, credit: tax },
      ].filter((l) => l.debit > 0 || l.credit > 0);
      this.store.atomically(() => {
        if (this.settleSales) this.settlements.append({ ref, amount: paid.totalPaid.amount, currency: paid.currency, at });
        this.journal.post({ ref, orderId: paid.orderId, kind: "sale", at, currency: paid.currency, lines });
        this.store.saveBooks(paid.orderId, { paid, fulfilledAt: null, cancelled: false, returned: {}, shippingRefunded: false, returns: [] });
        remember(null);
      });
      return null;
    }).then(() => undefined);
  }

  markFulfilled(key: string, orderId: string): Promise<void> {
    return this.once(key, "fulfilled", orderId, null, async (remember) => {
      const books = this.mustGet(orderId);
      if (books.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was cancelled`);
      this.store.atomically(() => {
        this.store.saveBooks(orderId, { ...books, fulfilledAt: books.fulfilledAt ?? this.clock() });
        remember(null);
      });
      return null;
    }).then(() => undefined);
  }

  /** Refunds some or all units after delivery. Partial returns can be repeated until nothing is left. */
  requestReturn(key: string, orderId: string, items: readonly ReturnItem[], override: Partial<RefundPolicy> = {}): Promise<ReturnRecord> {
    return this.once(key, "return", orderId, [items, override], async (remember) => {
      const books = this.mustGet(orderId);
      const policy = { ...this.policy, ...override };
      if (books.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was cancelled`);
      if (!books.fulfilledAt) throw new RefundError("NOT_FULFILLED", "only fulfilled orders can be returned; cancel it instead");
      const at = this.clock();
      if (at.getTime() > books.fulfilledAt.getTime() + policy.returnWindowDays * DAY_MS) {
        throw new RefundError("WINDOW_CLOSED", `the ${policy.returnWindowDays}-day return window has closed`);
      }
      const breakdown = calculateRefund(books.paid, books, items, policy);
      const record: ReturnRecord = { id: `${orderId}:ret:${books.returns.length + 1}`, orderId, items, breakdown, at };

      // Stock first, by a reference unique to this return line: repeating it is harmless, so a retry converges.
      const resellable = new Map<string, number>();
      for (const item of items) {
        if (item.condition === "resellable") resellable.set(item.sku, (resellable.get(item.sku) ?? 0) + item.qty);
      }
      if (this.restock) for (const [sku, qty] of resellable) await this.restock.receive(sku, qty, `${record.id}:${sku}`);

      const returned = { ...books.returned };
      for (const l of breakdown.lines) returned[l.sku] = (returned[l.sku] ?? 0) + l.qty;
      this.store.atomically(() => {
        this.settleRefund(`refund:${key}`, books.paid, "refund", breakdown, at);
        this.store.saveBooks(orderId, { ...books, returned, shippingRefunded: books.shippingRefunded || breakdown.shipping !== null, returns: [...books.returns, record] });
        remember(record);
      });
      return record;
    });
  }

  /** Refunds everything on a paid order that has not shipped, including shipping, with no fee. */
  cancelPaidOrder(key: string, orderId: string): Promise<ReturnRecord> {
    return this.once(key, "cancel", orderId, null, async (remember) => {
      const books = this.mustGet(orderId);
      if (books.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was already cancelled`);
      if (books.fulfilledAt) throw new RefundError("ALREADY_FULFILLED", "a shipped order must be returned, not cancelled");
      const at = this.clock();
      const items: ReturnItem[] = books.paid.lines.map((l) => ({ sku: l.sku, qty: l.qty, condition: "resellable" }));
      const breakdown = calculateRefund(books.paid, books, items, { ...this.policy, restockingFeeBps: 0, refundShippingOnFullReturn: true });
      const record: ReturnRecord = { id: `${orderId}:cancel`, orderId, items, breakdown, at };
      this.store.atomically(() => {
        this.settleRefund(`refund:${key}`, books.paid, "cancellation", breakdown, at);
        this.store.saveBooks(orderId, { ...books, cancelled: true, shippingRefunded: true, returns: [...books.returns, record] });
        remember(record);
      });
      return record;
    });
  }

  /** Whether the books know this order (a sale was recorded). */
  has(orderId: string): boolean {
    return this.store.getBooks(orderId) !== undefined;
  }

  summary(orderId: string): { captured: number; refunded: number; fees: number; kept: number } {
    const books = this.mustGet(orderId);
    const refunded = sum(books.returns.map((r) => r.breakdown.netRefund));
    const fees = sum(books.returns.map((r) => r.breakdown.restockingFee));
    return { captured: books.paid.totalPaid.amount, refunded, fees, kept: books.paid.totalPaid.amount - refunded };
  }

  details(orderId: string): { returns: readonly ReturnRecord[]; purchasedUnits: number; returnedUnits: number; cancelled: boolean; fulfilledAt: Date | null } {
    const books = this.mustGet(orderId);
    return {
      returns: books.returns,
      purchasedUnits: sum(books.paid.lines.map((l) => l.qty)),
      returnedUnits: sum(Object.values(books.returned)),
      cancelled: books.cancelled,
      fulfilledAt: books.fulfilledAt,
    };
  }

  reconcile(currency: string): ReconciliationReport {
    return reconcile(this.journal, this.settlements.records(), currency);
  }

  /** Provider first (idempotent by reference), then the books. Called inside `atomically`. */
  private settleRefund(ref: string, paid: PaidOrder, kind: "refund" | "cancellation", b: RefundBreakdown, at: Date): void {
    this.settlements.append({ ref, amount: -b.netRefund, currency: paid.currency, at });
    this.journal.post({ ref, orderId: paid.orderId, kind, at, currency: paid.currency, lines: refundLines(b) });
  }

  private mustGet(orderId: string): OrderBooks {
    const books = this.store.getBooks(orderId);
    if (!books) throw new RefundError("NOT_FOUND", `no order ${orderId}`);
    return books;
  }

  /**
   * Serialises work per order and makes it idempotent by key. A key that already succeeded returns its
   * saved result; the same key for a different request is refused; a failure is forgotten so it can be retried.
   */
  private once<T extends ReturnRecord | null>(
    key: string,
    op: string,
    orderId: string,
    payload: unknown,
    work: (remember: (result: ReturnRecord | null) => void) => Promise<T>,
  ): Promise<T> {
    if (!key.trim()) return Promise.reject(new RefundError("INVALID_INPUT", "idempotency key is required"));
    const fingerprint = JSON.stringify([op, orderId, payload]);
    return this.mutex.run(orderId, async () => {
      const prior = this.store.getRequest(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new RefundError("IDEMPOTENCY_CONFLICT", `key ${key} was used for a different request`);
        return prior.result as T;
      }
      return work((result) => {
        const raced = this.store.getRequest(key); // another order may have used this key a moment ago
        if (raced && raced.fingerprint !== fingerprint) throw new RefundError("IDEMPOTENCY_CONFLICT", `key ${key} was used for a different request`);
        if (!raced) this.store.saveRequest(key, { fingerprint, result });
      });
    });
  }
}
