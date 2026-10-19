import { add, money, type Money, MoneyError, multiplyRatio } from "@marketflow/money";

export type OrderState = "cart" | "reserved" | "paid" | "fulfilled" | "cancelled" | "returned";

export type OrderErrorCode =
  | "INVALID_TRANSITION"
  | "NOT_EDITABLE"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "EMPTY_CART"
  | "PAYMENT_DECLINED"
  | "IDEMPOTENCY_CONFLICT";

export class OrderError extends Error {
  constructor(
    readonly code: OrderErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The only legal moves. Anything not listed here is rejected. */
export const TRANSITIONS: Readonly<Record<OrderState, readonly OrderState[]>> = {
  cart: ["reserved", "cancelled"],
  reserved: ["paid", "cancelled"],
  paid: ["fulfilled", "cancelled"],
  fulfilled: ["returned"],
  cancelled: [],
  returned: [],
};

export const isTerminal = (state: OrderState): boolean => TRANSITIONS[state].length === 0;

export function assertCanTransition(from: OrderState, to: OrderState): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new OrderError("INVALID_TRANSITION", `cannot move order from ${from} to ${to}`);
  }
}

export interface OrderLine {
  readonly sku: string;
  readonly qty: number;
  readonly unitPrice: Money;
}

export interface OrderEvent {
  readonly from: OrderState | null;
  readonly to: OrderState;
  readonly at: Date;
}

export interface Order {
  readonly id: string;
  readonly currency: string;
  /** The customer who owns the order; null for orders created without one. */
  readonly customerId: string | null;
  readonly state: OrderState;
  readonly lines: readonly OrderLine[];
  readonly reservationIds: readonly string[];
  readonly paidAmount: Money | null;
  /** Set when a paid order is cancelled; consumed by the refund ledger later. */
  readonly refundDue: Money | null;
  /** Bumps on every change, so derived keys never collide across edits. */
  readonly version: number;
  readonly history: readonly OrderEvent[];
}

export function createOrder(id: string, currency: string, at: Date, customerId: string | null = null): Order {
  if (!id.trim()) throw new OrderError("INVALID_INPUT", "order id is required");
  try {
    money(0, currency);
  } catch (e) {
    if (e instanceof MoneyError) throw new OrderError("INVALID_INPUT", e.message);
    throw e;
  }
  return {
    id,
    currency,
    customerId,
    state: "cart",
    lines: [],
    reservationIds: [],
    paidAmount: null,
    refundDue: null,
    version: 1,
    history: [{ from: null, to: "cart", at }],
  };
}

function assertEditable(order: Order): void {
  if (order.state !== "cart") {
    throw new OrderError("NOT_EDITABLE", `order is ${order.state}; only a cart can be edited`);
  }
}

/** Adds a line, or increases the quantity if the SKU is already present at the same price. */
export function addItem(order: Order, sku: string, qty: number, unitPrice: Money): Order {
  assertEditable(order);
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new OrderError("INVALID_INPUT", `quantity must be a positive integer, got ${qty}`);
  }
  if (unitPrice.currency !== order.currency) {
    throw new OrderError("INVALID_INPUT", `price is ${unitPrice.currency}, order is ${order.currency}`);
  }
  const existing = order.lines.find((l) => l.sku === sku);
  if (existing && existing.unitPrice.amount !== unitPrice.amount) {
    throw new OrderError("INVALID_INPUT", `${sku} is already in the cart at a different price`);
  }
  const lines = existing
    ? order.lines.map((l) => (l.sku === sku ? { ...l, qty: l.qty + qty } : l))
    : [...order.lines, { sku, qty, unitPrice }];
  return { ...order, lines, version: order.version + 1 };
}

export function removeItem(order: Order, sku: string): Order {
  assertEditable(order);
  if (!order.lines.some((l) => l.sku === sku)) {
    throw new OrderError("INVALID_INPUT", `${sku} is not in the cart`);
  }
  return { ...order, lines: order.lines.filter((l) => l.sku !== sku), version: order.version + 1 };
}

export function subtotal(order: Order): Money {
  return order.lines.reduce(
    (sum, l) => add(sum, multiplyRatio(l.unitPrice, l.qty, 1)),
    money(0, order.currency),
  );
}

type Patch = Partial<Pick<Order, "reservationIds" | "paidAmount" | "refundDue">>;

export function transition(order: Order, to: OrderState, at: Date, patch: Patch = {}): Order {
  assertCanTransition(order.state, to);
  return {
    ...order,
    ...patch,
    state: to,
    version: order.version + 1,
    history: [...order.history, { from: order.state, to, at }],
  };
}
