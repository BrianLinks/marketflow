import { IdempotencyRegistry, KeyedMutex } from "@marketflow/concurrency";
import { Journal, type JournalLine } from "./journal.js";
import { calculateRefund } from "./refund-calc.js";
import { type ReconciliationReport, reconcile } from "./reconcile.js";
import { SettlementLog } from "./settlement.js";
import {
  DEFAULT_POLICY,
  type PaidOrder,
  type RefundBreakdown,
  RefundError,
  type RefundPolicy,
  type ReturnItem,
  type ReturnRecord,
} from "./types.js";

/** Where resellable returns go back on the shelf. InventoryService.receive satisfies this. */
export interface RestockPort {
  receive(sku: string, qty: number, ref: string): Promise<unknown>;
}

export interface ReturnServiceDeps {
  readonly journal?: Journal;
  readonly settlements?: SettlementLog;
  readonly restock?: RestockPort;
  readonly policy?: Partial<RefundPolicy>;
  readonly clock?: () => Date;
}

interface OrderState {
  readonly paid: PaidOrder;
  fulfilledAt: Date | null;
  cancelled: boolean;
  returned: Record<string, number>;
  shippingRefunded: boolean;
  returns: ReturnRecord[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);

function refundLines(b: RefundBreakdown, cashOut: number, fee: number): JournalLine[] {
  const lineGoods = sum(b.lines.map((l) => l.goods));
  const lines: JournalLine[] = [
    { account: "refunds", debit: lineGoods, credit: 0 },
    { account: "shipping_refunds", debit: b.shipping?.goods ?? 0, credit: 0 },
    { account: "tax_payable", debit: b.taxTotal, credit: 0 },
    { account: "cash", debit: 0, credit: cashOut },
    { account: "restocking_fees", debit: 0, credit: fee },
  ];
  return lines.filter((l) => l.debit > 0 || l.credit > 0);
}

export class ReturnService {
  readonly journal: Journal;
  readonly settlements: SettlementLog;
  private readonly restock: RestockPort | undefined;
  private readonly policy: RefundPolicy;
  private readonly clock: () => Date;
  private readonly orders = new Map<string, OrderState>();
  private readonly mutex = new KeyedMutex();
  private readonly registry = new IdempotencyRegistry<unknown>(
    (key) => new RefundError("IDEMPOTENCY_CONFLICT", `key ${key} was used for a different request`),
  );

  constructor(deps: ReturnServiceDeps = {}) {
    this.journal = deps.journal ?? new Journal();
    this.settlements = deps.settlements ?? new SettlementLog();
    this.restock = deps.restock;
    this.policy = { ...DEFAULT_POLICY, ...deps.policy };
    this.clock = deps.clock ?? (() => new Date());
  }

  /** Books a captured payment: cash in, revenue and tax payable out. */
  recordSale(key: string, paid: PaidOrder): Promise<void> {
    return this.once(key, "sale", paid.orderId, paid, async () => {
      if (this.orders.has(paid.orderId)) throw new RefundError("ALREADY_EXISTS", `order ${paid.orderId} already recorded`);
      if (paid.lines.length === 0) throw new RefundError("INVALID_INPUT", "order has no lines");
      const goods = sum(paid.lines.map((l) => (paid.taxInclusive ? l.net.amount - l.tax.amount : l.net.amount)));
      const shippingGoods = paid.taxInclusive ? paid.shipping.amount - paid.shippingTax.amount : paid.shipping.amount;
      const tax = sum(paid.lines.map((l) => l.tax.amount)) + paid.shippingTax.amount;
      if (goods + shippingGoods + tax !== paid.totalPaid.amount) {
        throw new RefundError("INVALID_INPUT", `lines add up to ${goods + shippingGoods + tax}, but totalPaid is ${paid.totalPaid.amount}`);
      }
      const at = this.clock();
      const ref = `sale:${paid.orderId}`;
      this.settlements.append({ ref, amount: paid.totalPaid.amount, currency: paid.currency, at });
      const lines: JournalLine[] = [
        { account: "cash", debit: paid.totalPaid.amount, credit: 0 },
        { account: "revenue", debit: 0, credit: goods },
        { account: "shipping_revenue", debit: 0, credit: shippingGoods },
        { account: "tax_payable", debit: 0, credit: tax },
      ].filter((l) => l.debit > 0 || l.credit > 0);
      this.journal.post({ ref, orderId: paid.orderId, kind: "sale", at, currency: paid.currency, lines });
      this.orders.set(paid.orderId, { paid, fulfilledAt: null, cancelled: false, returned: {}, shippingRefunded: false, returns: [] });
    });
  }

  markFulfilled(key: string, orderId: string): Promise<void> {
    return this.once(key, "fulfilled", orderId, null, async () => {
      const state = this.mustGet(orderId);
      if (state.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was cancelled`);
      state.fulfilledAt ??= this.clock();
    });
  }

  /** Refunds some or all units after delivery. Partial returns can be repeated until nothing is left. */
  requestReturn(key: string, orderId: string, items: readonly ReturnItem[]): Promise<ReturnRecord> {
    return this.once(key, "return", orderId, items, async () => {
      const state = this.mustGet(orderId);
      if (state.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was cancelled`);
      if (!state.fulfilledAt) throw new RefundError("NOT_FULFILLED", "only fulfilled orders can be returned; cancel it instead");
      const at = this.clock();
      if (at.getTime() > state.fulfilledAt.getTime() + this.policy.returnWindowDays * DAY_MS) {
        throw new RefundError("WINDOW_CLOSED", `the ${this.policy.returnWindowDays}-day return window has closed`);
      }
      const breakdown = calculateRefund(state.paid, state, items, this.policy);
      const seq = state.returns.length + 1;
      const record: ReturnRecord = { id: `${orderId}:ret:${seq}`, orderId, items, breakdown, at };
      this.settleRefund(`refund:${key}`, state.paid, "refund", breakdown, at);
      for (const item of items) {
        if (item.condition === "resellable" && this.restock) await this.restock.receive(item.sku, item.qty, record.id);
      }
      for (const l of breakdown.lines) state.returned[l.sku] = (state.returned[l.sku] ?? 0) + l.qty;
      if (breakdown.shipping) state.shippingRefunded = true;
      state.returns.push(record);
      return record;
    });
  }

  /** Refunds everything on a paid order that has not shipped, including shipping, with no fee. */
  cancelPaidOrder(key: string, orderId: string): Promise<ReturnRecord> {
    return this.once(key, "cancel", orderId, null, async () => {
      const state = this.mustGet(orderId);
      if (state.cancelled) throw new RefundError("ALREADY_REFUNDED", `order ${orderId} was already cancelled`);
      if (state.fulfilledAt) throw new RefundError("ALREADY_FULFILLED", "a shipped order must be returned, not cancelled");
      const at = this.clock();
      const items: ReturnItem[] = state.paid.lines.map((l) => ({ sku: l.sku, qty: l.qty, condition: "resellable" }));
      const breakdown = calculateRefund(state.paid, state, items, { ...this.policy, restockingFeeBps: 0, refundShippingOnFullReturn: true });
      const record: ReturnRecord = { id: `${orderId}:cancel`, orderId, items, breakdown, at };
      this.settleRefund(`refund:${key}`, state.paid, "cancellation", breakdown, at);
      state.cancelled = true;
      state.shippingRefunded = true;
      state.returns.push(record);
      return record;
    });
  }

  summary(orderId: string): { captured: number; refunded: number; fees: number; kept: number } {
    const state = this.mustGet(orderId);
    const refunded = sum(state.returns.map((r) => r.breakdown.netRefund));
    const fees = sum(state.returns.map((r) => r.breakdown.restockingFee));
    return { captured: state.paid.totalPaid.amount, refunded, fees, kept: state.paid.totalPaid.amount - refunded };
  }

  reconcile(currency: string): ReconciliationReport {
    return reconcile(this.journal, this.settlements.records(), currency);
  }

  /** Provider first (idempotent by reference), then the books, so a retry after a crash is safe. */
  private settleRefund(ref: string, paid: PaidOrder, kind: "refund" | "cancellation", b: RefundBreakdown, at: Date): void {
    this.settlements.append({ ref, amount: -b.netRefund, currency: paid.currency, at });
    this.journal.post({
      ref,
      orderId: paid.orderId,
      kind,
      at,
      currency: paid.currency,
      lines: refundLines(b, b.netRefund, b.restockingFee),
    });
  }

  private mustGet(orderId: string): OrderState {
    const state = this.orders.get(orderId);
    if (!state) throw new RefundError("NOT_FOUND", `no order ${orderId}`);
    return state;
  }

  private once<T>(key: string, op: string, orderId: string, payload: unknown, fn: () => Promise<T>): Promise<T> {
    if (!key.trim()) return Promise.reject(new RefundError("INVALID_INPUT", "idempotency key is required"));
    return this.registry.once(key, JSON.stringify([op, orderId, payload]), () => this.mutex.run(orderId, fn)) as Promise<T>;
  }
}
