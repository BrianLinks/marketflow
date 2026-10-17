import type { Money } from "@marketflow/money";

export type RefundErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "NOT_FULFILLED"
  | "ALREADY_FULFILLED"
  | "WINDOW_CLOSED"
  | "OVER_RETURN"
  | "ALREADY_REFUNDED"
  | "IDEMPOTENCY_CONFLICT"
  | "UNBALANCED_POSTING";

export class RefundError extends Error {
  constructor(
    readonly code: RefundErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** What the buyer paid for one line, taken from the pricing result. */
export interface PaidLine {
  readonly sku: string;
  readonly qty: number;
  /** Line amount after discounts, before tax is added (or including it, if prices include tax). */
  readonly net: Money;
  readonly tax: Money;
}

export interface PaidOrder {
  readonly orderId: string;
  readonly currency: string;
  /** True when `net` and `shipping` already contain their tax. */
  readonly taxInclusive: boolean;
  readonly lines: readonly PaidLine[];
  readonly shipping: Money;
  readonly shippingTax: Money;
  /** What was actually charged. Checked against the lines when the sale is recorded. */
  readonly totalPaid: Money;
}

export type Condition = "resellable" | "damaged";

export interface ReturnItem {
  readonly sku: string;
  readonly qty: number;
  readonly condition: Condition;
}

export interface RefundPolicy {
  readonly returnWindowDays: number;
  /** Basis points of the returned goods value kept as a restocking fee. */
  readonly restockingFeeBps: number;
  /** Refund shipping once the last unit has come back. */
  readonly refundShippingOnFullReturn: boolean;
}

export const DEFAULT_POLICY: RefundPolicy = {
  returnWindowDays: 30,
  restockingFeeBps: 0,
  refundShippingOnFullReturn: true,
};

/** All amounts are integer minor units. */
export interface RefundLine {
  readonly sku: string;
  readonly qty: number;
  readonly goods: number; // excluding tax
  readonly tax: number;
  readonly total: number; // goods + tax, before any restocking fee
}

export interface RefundBreakdown {
  readonly currency: string;
  readonly lines: readonly RefundLine[];
  readonly shipping: { readonly goods: number; readonly tax: number; readonly total: number } | null;
  readonly goodsTotal: number; // lines + shipping, excluding tax
  readonly taxTotal: number;
  readonly gross: number; // goodsTotal + taxTotal
  readonly restockingFee: number;
  /** Cash actually returned to the buyer: gross minus the fee. */
  readonly netRefund: number;
}

export interface ReturnRecord {
  readonly id: string;
  readonly orderId: string;
  readonly items: readonly ReturnItem[];
  readonly breakdown: RefundBreakdown;
  readonly at: Date;
}
