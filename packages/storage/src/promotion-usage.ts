import type { DatabaseSync } from "node:sqlite";
import { inTransaction } from "./transaction.js";

export interface UsageClaim {
  readonly promotionId: string;
  readonly maxUses?: number;
  readonly maxUsesPerCustomer?: number;
}

export interface UsageCount {
  readonly total: number;
  readonly byCustomer: number;
}

/**
 * Counts coupon redemptions so limits hold exactly. A redemption is held by a live order:
 * claimed at checkout, released if the order is cancelled or checkout fails.
 */
export class SqlitePromotionUsage {
  private readonly count;
  private readonly exists;
  private readonly insert;
  private readonly remove;

  constructor(private readonly db: DatabaseSync) {
    this.count = db.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(customer_id = ?), 0) AS mine
       FROM promotion_usage WHERE promotion_id = ? AND order_id <> ?`,
    );
    this.exists = db.prepare("SELECT 1 AS yes FROM promotion_usage WHERE promotion_id = ? AND order_id = ?");
    this.insert = db.prepare("INSERT INTO promotion_usage (promotion_id, order_id, customer_id, at) VALUES (?, ?, ?, ?)");
    this.remove = db.prepare("DELETE FROM promotion_usage WHERE order_id = ?");
  }

  /** Redemptions by other orders, for pricing. The order's own claims never count against it. */
  async counts(promotionIds: readonly string[], customerId: string, excludeOrderId: string): Promise<Record<string, UsageCount>> {
    const out: Record<string, UsageCount> = {};
    for (const id of promotionIds) {
      const row = this.count.get(customerId, id, excludeOrderId) as { total: number; mine: number };
      out[id] = { total: Number(row.total), byCustomer: Number(row.mine) };
    }
    return out;
  }

  /**
   * Takes every claim or none. Returns false, writing nothing, if any limit would be exceeded.
   * The check and the write happen under one write lock, so two buyers can never both take the last use.
   * Claiming again for the same order is harmless.
   */
  async claim(orderId: string, customerId: string, claims: readonly UsageClaim[], at: Date): Promise<boolean> {
    return inTransaction(this.db, () => {
      const fresh: UsageClaim[] = [];
      for (const c of claims) {
        if (this.exists.get(c.promotionId, orderId)) continue;
        const used = this.count.get(customerId, c.promotionId, orderId) as { total: number; mine: number };
        if (c.maxUses !== undefined && Number(used.total) >= c.maxUses) return false;
        if (c.maxUsesPerCustomer !== undefined && Number(used.mine) >= c.maxUsesPerCustomer) return false;
        fresh.push(c);
      }
      for (const c of fresh) this.insert.run(c.promotionId, orderId, customerId, at.toISOString());
      return true;
    });
  }

  async release(orderId: string): Promise<void> {
    this.remove.run(orderId);
  }
}
