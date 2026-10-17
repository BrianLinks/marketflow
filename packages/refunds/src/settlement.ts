import { RefundError } from "./types.js";

/** One money movement as the (simulated) payment provider reports it. Positive is money in. */
export interface SettlementRecord {
  readonly ref: string;
  readonly amount: number;
  readonly currency: string;
  readonly at: Date;
}

/** Stand-in for the payment provider's settlement report. Idempotent by reference. */
export class SettlementLog {
  private readonly rows = new Map<string, SettlementRecord>();

  append(record: SettlementRecord): SettlementRecord {
    const existing = this.rows.get(record.ref);
    if (existing) {
      if (existing.amount !== record.amount || existing.currency !== record.currency) {
        throw new RefundError("IDEMPOTENCY_CONFLICT", `settlement ${record.ref} already exists with a different amount`);
      }
      return existing;
    }
    this.rows.set(record.ref, record);
    return record;
  }

  records(): readonly SettlementRecord[] {
    return [...this.rows.values()];
  }
}
