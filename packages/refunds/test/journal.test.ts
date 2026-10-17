import { describe, expect, it } from "vitest";
import { Journal, RefundError, SettlementLog } from "../src/index.js";

const at = new Date("2026-01-01T00:00:00Z");
const post = (j: Journal, ref: string, lines: { account: string; debit: number; credit: number }[]) =>
  j.post({ ref, orderId: "o", kind: "sale", at, currency: "USD", lines });

describe("journal", () => {
  it("accepts balanced postings and reports a balanced trial balance", () => {
    const j = new Journal();
    post(j, "a", [{ account: "cash", debit: 100, credit: 0 }, { account: "revenue", debit: 0, credit: 100 }]);
    const tb = j.trialBalance("USD");
    expect(tb.balanced).toBe(true);
    expect(tb.accounts).toEqual({ cash: 100, revenue: -100 });
  });
  it("refuses unbalanced, one-sided, fractional and negative postings", () => {
    const j = new Journal();
    const bad = (lines: { account: string; debit: number; credit: number }[]) => {
      try {
        post(j, `r${Math.random()}`, lines);
        return "ok";
      } catch (e) {
        return e instanceof RefundError ? e.code : "other";
      }
    };
    expect(bad([{ account: "cash", debit: 100, credit: 0 }, { account: "revenue", debit: 0, credit: 99 }])).toBe("UNBALANCED_POSTING");
    expect(bad([{ account: "cash", debit: 100, credit: 0 }])).toBe("UNBALANCED_POSTING");
    expect(bad([{ account: "a", debit: 1.5, credit: 0 }, { account: "b", debit: 0, credit: 1.5 }])).toBe("UNBALANCED_POSTING");
    expect(bad([{ account: "a", debit: -1, credit: 0 }, { account: "b", debit: 0, credit: -1 }])).toBe("UNBALANCED_POSTING");
    expect(bad([{ account: "a", debit: 5, credit: 5 }, { account: "b", debit: 0, credit: 0 }])).toBe("UNBALANCED_POSTING");
    expect(j.postings()).toHaveLength(0);
  });
  it("is idempotent by reference and rejects a changed repeat", () => {
    const j = new Journal();
    const lines = [{ account: "cash", debit: 5, credit: 0 }, { account: "revenue", debit: 0, credit: 5 }];
    const first = post(j, "x", lines);
    expect(post(j, "x", lines)).toBe(first);
    expect(j.postings()).toHaveLength(1);
    expect(() => post(j, "x", [{ account: "cash", debit: 6, credit: 0 }, { account: "revenue", debit: 0, credit: 6 }])).toThrow(/different content/);
  });
});

describe("settlement log", () => {
  it("is idempotent by reference and rejects a changed amount", () => {
    const log = new SettlementLog();
    log.append({ ref: "r", amount: 5, currency: "USD", at });
    log.append({ ref: "r", amount: 5, currency: "USD", at });
    expect(log.records()).toHaveLength(1);
    expect(() => log.append({ ref: "r", amount: 6, currency: "USD", at })).toThrow(RefundError);
  });
});
