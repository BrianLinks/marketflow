import type { Money } from "@marketflow/money";
import {
  addItem,
  assertCanTransition,
  createOrder,
  type Order,
  OrderError,
  removeItem,
  subtotal,
  transition,
} from "./order.js";
import type { InventoryPort, OrderRepository, PaymentPort } from "./ports.js";

export interface OrderServiceDeps {
  readonly orders: OrderRepository;
  readonly inventory: InventoryPort;
  readonly payments: PaymentPort;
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
  private readonly clock: () => Date;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly seen = new Map<string, { fingerprint: string; result: Promise<Order> }>();

  constructor(deps: OrderServiceDeps) {
    this.orders = deps.orders;
    this.inventory = deps.inventory;
    this.payments = deps.payments;
    this.clock = deps.clock ?? (() => new Date());
  }

  get(id: string): Promise<Order | undefined> {
    return this.orders.get(id);
  }

  createCart(key: string, orderId: string, currency: string): Promise<Order> {
    return this.once(key, "createCart", orderId, [currency], async () => {
      if (await this.orders.get(orderId)) throw new OrderError("ALREADY_EXISTS", `order ${orderId} exists`);
      const order = createOrder(orderId, currency, this.clock());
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

  /** Reserves stock for every line. All lines or none: partial reservations are released. */
  checkout(key: string, orderId: string): Promise<Order> {
    return this.once(key, "checkout", orderId, [], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "reserved");
      if (order.lines.length === 0) throw new OrderError("EMPTY_CART", "cannot check out an empty cart");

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
      const next = transition(order, "reserved", this.clock(), { reservationIds: made });
      await this.orders.save(next);
      return next;
    });
  }

  /** Charges the order total. A decline leaves the order reserved so payment can be retried. */
  pay(key: string, orderId: string): Promise<Order> {
    return this.once(key, "pay", orderId, [], async () => {
      const order = await this.load(orderId);
      assertCanTransition(order.state, "paid");
      const amount = subtotal(order);
      const result = await this.payments.charge({ key, orderId, amount });
      if (result.status === "declined") throw new OrderError("PAYMENT_DECLINED", result.reason);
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
    const prior = this.seen.get(key);
    if (prior) {
      return prior.fingerprint === fingerprint
        ? prior.result
        : Promise.reject(new OrderError("IDEMPOTENCY_CONFLICT", `key ${key} was used for a different request`));
    }
    const result = this.exclusive(orderId, fn);
    this.seen.set(key, { fingerprint, result });
    result.catch(() => {
      if (this.seen.get(key)?.result === result) this.seen.delete(key);
    });
    return result;
  }

  private exclusive<T>(orderId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(orderId) ?? Promise.resolve();
    const run = previous.then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(orderId, tail);
    void tail.then(() => {
      if (this.locks.get(orderId) === tail) this.locks.delete(orderId);
    });
    return run;
  }
}

