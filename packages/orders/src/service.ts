import { IdempotencyRegistry, KeyedMutex } from "@marketflow/concurrency";
import type { Money } from "@marketflow/money";
import {
  addItem,
  assertCanTransition,
  assertQuoteMatches,
  createOrder,
  type Order,
  OrderError,
  type OrderQuote,
  removeItem,
  subtotal,
  transition,
} from "./order.js";
import type { InventoryPort, OrderRepository, PaymentPort } from "./ports.js";

/**
 * Side effects that must happen as part of a transition, such as booking the sale.
 * Each runs after the real-world step succeeded and before the order is saved, so if one
 * fails the order stays where it was and the same request can be retried. They must be idempotent.
 */
export interface OrderHooks {
  afterCharge?(order: Order, charge: { amount: Money; reference: string }): Promise<void>;
  afterFulfilled?(order: Order): Promise<void>;
  /** Called with the order as it was before cancelling, so a paid order can be recognised and refunded. */
  afterCancelled?(order: Order): Promise<void>;
}

export interface OrderServiceDeps {
  readonly orders: OrderRepository;
  readonly inventory: InventoryPort;
  readonly payments: PaymentPort;
  readonly hooks?: OrderHooks;
  /** How long a payment attempt may hold the stock for. */
  readonly paymentHoldMs?: number;
  readonly clock?: () => Date;
}

/**
 * Every mutating method takes an idempotency key:
 * - the same key and same request returns the original result without repeating side effects;
 * - the same key with a different request is rejected;
 * - failed requests are not remembered, so they can be retried.
 * Operations on one order run one at a time.
 */
export class OrderService {
  private readonly orders: OrderRepository;
  private readonly inventory: InventoryPort;
  private readonly payments: PaymentPort;
  private readonly hooks: OrderHooks;
  private readonly paymentHoldMs: number;
  private readonly clock: () => Date;
  private readonly mutex = new KeyedMutex();
  private readonly registry = new IdempotencyRegistry<Order>(
    (key) => new OrderError("IDEMPOTENCY_CONFLICT", `key ${key} was used for a different request`),
  );

  constructor(deps: OrderServiceDeps) {
    this.orders = deps.orders;
    this.inventory = deps.inventory;
    this.payments = deps.payments;
    this.hooks = deps.hooks ?? {};
    this.paymentHoldMs = deps.paymentHoldMs ?? 15 * 60 * 1000;
    this.clock = deps.clock ?? (() => new Date());
  }

  get(id: string): Promise<Order | undefined> {
    return this.orders.get(id);
  }

  createCart(key: string, orderId: string, currency: string, customerId: string | null = null): Promise<Order> {
    return this.once(key, "createCart", orderId, [currency, customerId], async () => {
      if (await this.orders.get(orderId)) throw new OrderError("ALREADY_EXISTS", `order ${orderId} exists`);
      const order = createOrder(orderId, currency, this.clock(), customerId);
      await this.orders.save(order);
      return order;
    });
  }

  addItem(key: string, orderId: string, sku: string, qty: number, unitPrice: Money): Promise<Order> {
    return this.once(key, "addItem", orderId, [sku, qty, unitPrice.amount, unitPrice.currency], () =>
      this.update(orderId, (o) => addItem(o, sku, qty, unitPrice)),
    );
  }

  removeItem(key: string, orderId: string, sku: string): Promise<Order> {
    return this.once(key, "removeItem", orderId, [sku], () => this.update(orderId, (o) => removeItem(o, sku)));
  }

  /**
   * Reserves stock for every line (all or none) and fixes the price. With a quote, the buyer
   * pays the quote's total; without one, the plain sum of the lines.
   */
  checkout(key: string, orderId: string, quote: OrderQuote | null = null): Promise<Order> {
    return this.once(key, "checkout", orderId, [quote?.inputs ?? null], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "reserved");
      if (order.lines.length === 0) throw new OrderError("EMPTY_CART", "cannot check out an empty cart");
      if (quote) assertQuoteMatches(order, quote);

      const made: string[] = [];
      try {
        for (const line of order.lines) {
          const r = await this.inventory.reserve({
            key: `order:${order.id}:v${order.version}:${line.sku}`,
            sku: line.sku,
            qty: line.qty,
          });
          made.push(r.id);
        }
      } catch (error) {
        await Promise.allSettled(made.map((id) => this.inventory.release(id)));
        throw error;
      }
      const next = transition(order, "reserved", this.clock(), { reservationIds: made, ...(quote ? { quote } : {}) });
      await this.orders.save(next);
      return next;
    });
  }

  /** Charges the order total. A decline leaves the order reserved so payment can be retried. */
  pay(key: string, orderId: string, method?: string): Promise<Order> {
    return this.once(key, "pay", orderId, [method ?? null], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "paid");
      const amount = order.quote ? order.quote.total : subtotal(order);

      // Nobody is charged for stock we can no longer promise: this fails first if a hold has lapsed.
      const until = new Date(this.clock().getTime() + this.paymentHoldMs);
      for (const id of order.reservationIds) await this.inventory.extend(id, until);
      const result = await this.payments.charge({ key, orderId, amount, ...(method === undefined ? {} : { method }) });
      if (result.status === "declined") throw new OrderError("PAYMENT_DECLINED", result.reason);
      // Paid: the stock now belongs to this order until it is shipped or cancelled.
      for (const id of order.reservationIds) await this.inventory.pin(id);
      await this.hooks.afterCharge?.(order, { amount, reference: result.reference });
      const next = transition(order, "paid", this.clock(), { paidAmount: amount });
      await this.orders.save(next);
      return next;
    });
  }

  /** Commits reserved stock permanently. Safe to retry: inventory commits are idempotent. */
  fulfill(key: string, orderId: string): Promise<Order> {
    return this.once(key, "fulfill", orderId, [], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "fulfilled");
      for (const id of order.reservationIds) await this.inventory.commit(id);
      await this.hooks.afterFulfilled?.(order);
      const next = transition(order, "fulfilled", this.clock());
      await this.orders.save(next);
      return next;
    });
  }

  /** Releases held stock. A paid order is flagged with the refund it is owed. */
  cancel(key: string, orderId: string): Promise<Order> {
    return this.once(key, "cancel", orderId, [], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "cancelled");
      for (const id of order.reservationIds) await this.inventory.release(id);
      await this.hooks.afterCancelled?.(order);
      const refundDue = order.state === "paid" ? order.paidAmount : null;
      const next = transition(order, "cancelled", this.clock(), refundDue ? { refundDue } : {});
      await this.orders.save(next);
      return next;
    });
  }

  /** Whole-order return. Partial returns arrive with the refund ledger. */
  markReturned(key: string, orderId: string): Promise<Order> {
    return this.once(key, "markReturned", orderId, [], () =>
      this.update(orderId, (o) => transition(o, "returned", this.clock())),
    );
  }

  private async load(id: string): Promise<Order> {
    const order = await this.orders.get(id);
    if (!order) throw new OrderError("NOT_FOUND", `no order ${id}`);
    return order;
  }

  private async update(id: string, fn: (o: Order) => Order): Promise<Order> {
    const next = fn(await this.load(id));
    await this.orders.save(next);
    return next;
  }

  private once(key: string, op: string, orderId: string, args: unknown[], fn: () => Promise<Order>): Promise<Order> {
    if (!key.trim()) return Promise.reject(new OrderError("INVALID_INPUT", "idempotency key is required"));
    const fingerprint = JSON.stringify([op, orderId, args]);
    return this.registry.once(key, fingerprint, () => this.mutex.run(orderId, fn));
  }
}
