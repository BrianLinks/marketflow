import { CatalogError } from "@marketflow/catalog";
import { InventoryError } from "@marketflow/inventory";
import { MoneyError } from "@marketflow/money";
import { PricingError } from "@marketflow/pricing";
import { RefundError } from "@marketflow/refunds";
import { OrderError } from "@marketflow/orders";
import { StorageError } from "@marketflow/storage";
import { PaymentTimeoutError } from "./payments.js";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface MappedError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

const ORDER_STATUS: Record<string, number> = {
  INVALID_TRANSITION: 409,
  NOT_EDITABLE: 409,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  EMPTY_CART: 422,
  PAYMENT_DECLINED: 402,
  IDEMPOTENCY_CONFLICT: 409,
};

const REFUND_STATUS: Record<string, number> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  NOT_FULFILLED: 409,
  ALREADY_FULFILLED: 409,
  WINDOW_CLOSED: 409,
  OVER_RETURN: 409,
  ALREADY_REFUNDED: 409,
  IDEMPOTENCY_CONFLICT: 409,
};

const INVENTORY_STATUS: Record<string, number> = {
  INVALID_QUANTITY: 400,
  INSUFFICIENT_STOCK: 409,
  RESERVATION_NOT_FOUND: 404,
  RESERVATION_EXPIRED: 409,
  INVALID_STATE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  BELOW_RESERVED: 409,
};

/** Turns any thrown value into a safe HTTP answer. Unknown errors never leak their message. */
export function mapError(error: unknown): MappedError {
  if (error instanceof HttpError) {
    return { status: error.status, code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) };
  }
  if (error instanceof OrderError) {
    return { status: ORDER_STATUS[error.code] ?? 400, code: error.code, message: error.message };
  }
  if (error instanceof RefundError) {
    // An unbalanced posting is a bug on our side, not something the caller can fix.
    if (error.code === "UNBALANCED_POSTING") return { status: 500, code: "INTERNAL_ERROR", message: "something went wrong on our side" };
    return { status: REFUND_STATUS[error.code] ?? 400, code: error.code, message: error.message };
  }
  if (error instanceof InventoryError) {
    return { status: INVENTORY_STATUS[error.code] ?? 400, code: error.code, message: error.message };
  }
  if (error instanceof CatalogError || error instanceof MoneyError) {
    return { status: 400, code: "INVALID_INPUT", message: error.message };
  }
  if (error instanceof PricingError) {
    const status = error.code === "EMPTY_CART" || error.code === "SHIPPING_UNAVAILABLE" ? 422 : 400;
    return { status, code: error.code, message: error.message };
  }
  if (error instanceof PaymentTimeoutError) {
    return { status: 504, code: "PAYMENT_TIMEOUT", message: `${error.message}. Retry with the same Idempotency-Key.` };
  }
  if (error instanceof StorageError && error.code === "STALE_WRITE") {
    return { status: 409, code: "CONFLICT", message: "the resource changed while you were editing it; reload and retry" };
  }
  // Errors raised by Fastify itself (bad JSON, body too large, rate limit...) carry a client status.
  const e = error as { statusCode?: unknown; code?: unknown; message?: unknown };
  if (typeof e?.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
    return { status: e.statusCode, code: typeof e.code === "string" ? e.code : "BAD_REQUEST", message: String(e.message) };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: "something went wrong on our side" };
}
