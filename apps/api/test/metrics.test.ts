import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { CustomerRow, DailySales, StockRow } from "@marketflow/storage";
import { addMonths, daysInMonth, isoDay, monthKey, parseMonth, startOfDay, startOfMonth } from "../src/dates.js";
import { customerSegments, fillMonth, pctChange, ratePct, stockLevels, stockWarnings } from "../src/metrics.js";

describe("dates", () => {
  it("parses only real months, strictly", () => {
    expect(parseMonth("2026-06")?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    for (const bad of ["2026-13", "2026-00", "2026-6", "26-06", "2026-06-01", " 2026-06", "1999-12", "2101-01", "", "June"]) {
      expect(parseMonth(bad), bad).toBeNull();
    }
  });
  it("knows month lengths, including leap years", () => {
    expect(daysInMonth(parseMonth("2026-02") as Date)).toBe(28);
    expect(daysInMonth(parseMonth("2028-02") as Date)).toBe(29);
    expect(daysInMonth(parseMonth("2026-06") as Date)).toBe(30);
    expect(daysInMonth(parseMonth("2026-07") as Date)).toBe(31);
  });
  it("steps across year boundaries", () => {
    expect(monthKey(addMonths(parseMonth("2026-12") as Date, 1))).toBe("2027-01");
    expect(monthKey(addMonths(parseMonth("2026-01") as Date, -1))).toBe("2025-12");
  });
  it("works in UTC whatever the machine's timezone", () => {
    const late = new Date("2026-06-30T23:59:59.999Z");
    expect(startOfDay(late).toISOString()).toBe("2026-06-30T00:00:00.000Z");
    expect(startOfMonth(late).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(isoDay(late)).toBe("2026-06-30");
  });
});

describe("percentages", () => {
  it("changes are relative and rounded to one decimal; nothing to compare gives null", () => {
    expect(pctChange(110, 100)).toBe(10);
    expect(pctChange(90, 100)).toBe(-10);
    expect(pctChange(1, 3)).toBe(-66.7);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(0, 0)).toBeNull();
    expect(pctChange(0, 50)).toBe(-100);
  });
  it("rates are shares of a whole; an empty whole gives null", () => {
    expect(ratePct(1, 3)).toBe(33.3);
    expect(ratePct(0, 10)).toBe(0);
    expect(ratePct(5, 0)).toBeNull();
  });
});

describe("a month of sales", () => {
  const june = parseMonth("2026-06") as Date;
  it("has one entry per day, zero where nothing sold", () => {
    const days = fillMonth(june, [{ day: "2026-06-03", net: 500, orders: 2 }]);
    expect(days).toHaveLength(30);
    expect(days[0]).toEqual({ date: "2026-06-01", net: 0, orders: 0 });
    expect(days[2]).toEqual({ date: "2026-06-03", net: 500, orders: 2 });
    expect(days[29]?.date).toBe("2026-06-30");
  });
  it("keeps negative days (a refund day) and ignores days outside the month", () => {
    const days = fillMonth(june, [{ day: "2026-06-10", net: -300, orders: 0 }, { day: "2026-07-01", net: 999, orders: 1 }, { day: "2026-05-31", net: 999, orders: 1 }]);
    expect(days.find((d) => d.date === "2026-06-10")?.net).toBe(-300);
    expect(days.reduce((s, d) => s + d.net, 0)).toBe(-300);
  });
  it("property: totals are preserved for any in-month data", () => {
    const day = fc.integer({ min: 1, max: 30 });
    fc.assert(
      fc.property(fc.uniqueArray(day, { maxLength: 30 }), fc.integer({ min: -1e6, max: 1e6 }), (dayNumbers, amount) => {
        const daily: DailySales[] = dayNumbers.map((d) => ({ day: `2026-06-${String(d).padStart(2, "0")}`, net: amount, orders: 1 }));
        const filled = fillMonth(june, daily);
        expect(filled).toHaveLength(30);
        expect(filled.reduce((s, d) => s + d.net, 0)).toBe(amount * dayNumbers.length + 0); // "+ 0" turns -0 into 0
      }),
    );
  });
});

describe("stock warnings", () => {
  const row = (extra: Partial<StockRow>): StockRow => ({ sku: "SKU-1", productName: "Tee", attributes: {}, onHand: 100, reserved: 0, sold: 0, onOrder: 0, ...extra });
  const opts = { lookbackDays: 14, thresholdDays: 14, targetDays: 30 };

  it("flags stock that will run out within the threshold at the recent rate", () => {
    // 28 sold in 14 days = 2 a day; 20 available = 10 days of cover
    const [w] = stockWarnings([row({ onHand: 20, sold: 28 })], opts);
    expect(w).toMatchObject({ available: 20, soldPerDay: 2, daysOfCover: 10, severity: "low", coverPct: 71 });
  });
  it("does not flag comfortable or dormant stock", () => {
    expect(stockWarnings([row({ onHand: 100, sold: 28 }), row({ sku: "SKU-2", onHand: 5, sold: 0 })], opts)).toEqual([]);
  });
  it("always flags what cannot be sold right now, even with no recent sales", () => {
    const w = stockWarnings([row({ onHand: 0 }), row({ sku: "SKU-2", onHand: 4, reserved: 4, sold: 10 })], opts);
    expect(w.map((x) => [x.sku, x.severity])).toEqual([["SKU-2", "out"], ["SKU-1", "out"]]); // sells faster first
    expect(w.every((x) => x.coverPct === 0 && x.available === 0)).toBe(true);
  });
  it("stock reserved for orders is not available", () => {
    const [w] = stockWarnings([row({ onHand: 20, reserved: 15, sold: 28 })], opts);
    expect(w).toMatchObject({ available: 5, daysOfCover: 2.5, severity: "critical" });
  });
  it("suggests enough to reach the target cover, counting what is already on order", () => {
    // 2 a day for 30 days = 60 needed; 20 on hand
    expect(stockWarnings([row({ onHand: 20, sold: 28 })], opts)[0]?.suggestedQty).toBe(40);
    expect(stockWarnings([row({ onHand: 20, sold: 28, onOrder: 25 })], opts)[0]?.suggestedQty).toBe(15);
    expect(stockWarnings([row({ onHand: 20, sold: 28, onOrder: 100 })], opts)[0]?.suggestedQty).toBe(0);
    expect(stockWarnings([row({ onHand: 0, sold: 0 })], opts)[0]?.suggestedQty).toBeNull(); // no sales to go on
  });
  it("puts the most urgent first: out of stock, then least cover", () => {
    const w = stockWarnings(
      [row({ sku: "SKU-A", onHand: 20, sold: 28 }), row({ sku: "SKU-B", onHand: 4, sold: 28 }), row({ sku: "SKU-C", onHand: 0, sold: 5 }), row({ sku: "SKU-D", onHand: 27, sold: 28 })],
      opts,
    );
    expect(w.map((x) => x.sku)).toEqual(["SKU-C", "SKU-B", "SKU-A", "SKU-D"]);
  });
  it("labels with the product name and its attributes", () => {
    const [w] = stockWarnings([row({ onHand: 0, attributes: { colour: "Red", size: "M" } })], opts);
    expect(w?.label).toBe("Tee · Red · M");
    expect(stockWarnings([row({ onHand: 0 })], opts)[0]?.label).toBe("Tee");
  });
  it("property: every warning meets the criteria, the bar stays in 0-100, and nothing is invented", () => {
    const rowArb = fc.record({ onHand: fc.integer({ min: 0, max: 500 }), reserved: fc.integer({ min: 0, max: 500 }), sold: fc.integer({ min: 0, max: 400 }), onOrder: fc.integer({ min: 0, max: 300 }) });
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 30 }), (rows) => {
        const stock = rows.map((r, i) => row({ sku: `SKU-${i}`, onHand: r.onHand, reserved: Math.min(r.reserved, r.onHand), sold: r.sold, onOrder: r.onOrder }));
        const w = stockWarnings(stock, opts);
        expect(w.length).toBeLessThanOrEqual(stock.length);
        for (const x of w) {
          expect(x.coverPct).toBeGreaterThanOrEqual(0);
          expect(x.coverPct).toBeLessThanOrEqual(100);
          expect(x.available).toBeGreaterThanOrEqual(0);
          expect(x.available === 0 || (x.daysOfCover !== null && x.daysOfCover < 14.05)).toBe(true);
          if (x.suggestedQty !== null) expect(x.suggestedQty).toBeGreaterThanOrEqual(0);
        }
        const skus = w.map((x) => x.sku);
        expect(new Set(skus).size).toBe(skus.length);
      }),
    );
  });
});

describe("stock levels", () => {
  const row = (extra: Partial<StockRow>): StockRow => ({ sku: "SKU-1", productName: "Tee", attributes: {}, onHand: 100, reserved: 0, sold: 0, onOrder: 0, ...extra });
  const opts = { lookbackDays: 14, thresholdDays: 14, targetDays: 30 };
  it("lists every SKU, marking the ones that need no attention as ok", () => {
    const all = stockLevels([row({ sku: "SKU-A", onHand: 100, sold: 28 }), row({ sku: "SKU-B", onHand: 5, sold: 28 }), row({ sku: "SKU-C", onHand: 0 }), row({ sku: "SKU-D", onHand: 9, sold: 0 })], opts);
    expect(all.map((x) => [x.sku, x.severity])).toEqual([["SKU-A", "ok"], ["SKU-B", "critical"], ["SKU-C", "out"], ["SKU-D", "ok"]]);
    expect(all[3]?.coverPct).toBe(100); // not selling, so nothing to run out of
  });
  it("warnings are exactly the non-ok levels", () => {
    const rows = [row({ sku: "SKU-A", onHand: 100, sold: 28 }), row({ sku: "SKU-B", onHand: 5, sold: 28 })];
    expect(stockWarnings(rows, opts).map((w) => w.sku)).toEqual(stockLevels(rows, opts).filter((l) => l.severity !== "ok").map((l) => l.sku));
  });
});

describe("customer segments", () => {
  const now = new Date("2026-06-17T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const c = (paidOrders: number, joinedDaysAgo = 30, lastPaidDaysAgo: number | null = paidOrders ? 30 : null): CustomerRow => ({
    id: `u${Math.random()}`, joinedAt: ago(joinedDaysAgo), paidOrders, lastPaidAt: lastPaidDaysAgo === null ? null : ago(lastPaidDaysAgo),
  });

  it("puts each customer in exactly one group, by paid orders", () => {
    const s = customerSegments([c(0), c(1), c(2), c(3), c(4), c(9)], now);
    expect(s.map((x) => [x.key, x.count])).toEqual([["none", 1], ["first", 1], ["repeat", 2], ["loyal", 2]]);
  });
  it("shares add to about 100 and an empty shop has no division by zero", () => {
    const s = customerSegments([c(0), c(1), c(1), c(5)], now);
    expect(s.map((x) => x.sharePct)).toEqual([25, 50, 0, 25]);
    expect(customerSegments([], now).every((x) => x.count === 0 && x.sharePct === 0)).toBe(true);
  });
  it("counts who is new this week: signups for 'no purchase yet', recent buyers for the rest", () => {
    const s = customerSegments([c(0, 3), c(0, 20), c(1, 40, 2), c(1, 40, 8), c(2, 40, 7)], now);
    expect(s.find((x) => x.key === "none")?.newThisWeek).toBe(1);
    expect(s.find((x) => x.key === "first")?.newThisWeek).toBe(1);
    expect(s.find((x) => x.key === "repeat")?.newThisWeek).toBe(1); // exactly 7 days ago is included
  });
  it("property: segments always partition the customers", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 12 }), { maxLength: 80 }), (counts) => {
        const s = customerSegments(counts.map((n) => c(n)), now);
        expect(s.reduce((sum, x) => sum + x.count, 0)).toBe(counts.length);
        expect(s.every((x) => x.newThisWeek <= x.count)).toBe(true);
      }),
    );
  });
});
