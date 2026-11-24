import { createHash } from "node:crypto";
import type { PaymentPort, PaymentRequest, PaymentResult } from "@marketflow/orders";
import type { SettlementPort } from "@marketflow/refunds";

export class PaymentTimeoutError extends Error {
  constructor() {
    super("the payment provider did not answer; nothing was charged");
  }
}

const reference = (key: string) => `sim_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;

/**
 * A stand-in payment provider with deterministic behaviour, chosen by the payment method token:
 *   tok_approve (default)  approved
 *   tok_decline            declined: card declined
 *   tok_insufficient       declined: insufficient funds
 *   tok_timeout            always times out
 *   tok_flaky              times out on the first attempt of a request, approves the retry
 * Like real providers it de-duplicates by idempotency key: a repeated key never charges twice.
 * No real money moves and no external service is called.
 */
export class SimulatedPayments implements PaymentPort {
  readonly approved: PaymentRequest[] = [];
  private readonly settled = new Map<string, PaymentResult>();
  private readonly attempts = new Map<string, number>();

  /** `settlements` is the provider's settlement report; every approved charge is written to it. */
  constructor(private readonly opts: { settlements?: SettlementPort; clock?: () => Date } = {}) {}

  async charge(req: PaymentRequest): Promise<PaymentResult> {
    const prior = this.settled.get(req.key);
    if (prior) return prior;

    const attempt = (this.attempts.get(req.key) ?? 0) + 1;
    this.attempts.set(req.key, attempt);

    let result: PaymentResult;
    switch (req.method ?? "tok_approve") {
      case "tok_approve":
        result = { status: "approved", reference: reference(req.key) };
        break;
      case "tok_decline":
        result = { status: "declined", reason: "card declined" };
        break;
      case "tok_insufficient":
        result = { status: "declined", reason: "insufficient funds" };
        break;
      case "tok_timeout":
        throw new PaymentTimeoutError();
      case "tok_flaky":
        if (attempt === 1) throw new PaymentTimeoutError();
        result = { status: "approved", reference: reference(req.key) };
        break;
      default:
        result = { status: "declined", reason: "unknown payment method" };
    }
    this.settled.set(req.key, result);
    if (result.status === "approved") {
      this.approved.push(req);
      this.opts.settlements?.append({ ref: `sale:${req.orderId}`, amount: req.amount.amount, currency: req.amount.currency, at: (this.opts.clock ?? (() => new Date()))() });
    }
    return result;
  }
}
