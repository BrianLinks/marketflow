import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { PricingEngine, type Promotion, PricingError } from "../src/index.js";
import { baseConfig, ctxFor, line, usd } from "./helpers.js";

const noTax = { ...baseConfig, taxRules: [], shippingTaxCategory: null };
const engine = (promotions: Promotion[]) => new PricingEngine({ ...noTax, promotions });
const pct = (id: string, bps: number, extra: Partial<Promotion> = {}): Promotion => ({
  id, name: id, priority: 0, effect: { type: "percent", bps, target: { kind: "all" } }, ...extra,
});

describe("effects", () => {
  it("percent rounds half-even per line: 10% of 1999 is 200", () => {
    const r = engine([pct("auto", 1000)]).price(ctxFor([line("A", 1, 1999)]));
    expect(r.discountTotal.amount).toBe(200);
  });

  it("fixed discount is capped at the targeted total and split by value", () => {
    const fixed: Promotion = { id: "f", name: "f", priority: 0, effect: { type: "fixed", amount: usd(1000), target: { kind: "all" } } };
    const r = engine([fixed]).price(ctxFor([line("A", 1, 3000), line("B", 1, 1000)]));
    expect(r.lines.map((l) => l.discount.amount)).toEqual([750, 250]);
    const big = engine([{ ...fixed, effect: { type: "fixed", amount: usd(99999), target: { kind: "all" } } }]);
    expect(big.price(ctxFor([line("A", 1, 300)])).discountTotal.amount).toBe(300);
  });

  it("buy 2 get 1 free gives 2 free units out of 7", () => {
    const bogo: Promotion = { id: "b", name: "b", priority: 0, effect: { type: "bogo", buyQty: 2, getQty: 1, getBps: 10000, target: { kind: "all" } } };
    const r = engine([bogo]).price(ctxFor([line("A", 7, 1000)]));
    expect(r.discountTotal.amount).toBe(2000);
  });

  it("buy 1 get 1 half off", () => {
    const bogo: Promotion = { id: "b", name: "b", priority: 0, effect: { type: "bogo", buyQty: 1, getQty: 1, getBps: 5000, target: { kind: "all" } } };
    expect(engine([bogo]).price(ctxFor([line("A", 4, 1000)])).discountTotal.amount).toBe(1000);
  });

  it("targets only the named SKUs or categories", () => {
    const skuPromo = pct("s", 5000, { effect: { type: "percent", bps: 5000, target: { kind: "skus", skus: ["A"] } } });
    const catPromo = pct("c", 5000, { effect: { type: "percent", bps: 5000, target: { kind: "categories", categories: ["toys"] } } });
    const lines = [line("A", 1, 1000), line("B", 1, 1000, { categoryId: "toys" })];
    expect(engine([skuPromo]).price(ctxFor(lines)).lines.map((l) => l.discount.amount)).toEqual([500, 0]);
    expect(engine([catPromo]).price(ctxFor(lines)).lines.map((l) => l.discount.amount)).toEqual([0, 500]);
  });
});

describe("eligibility", () => {
  const coupon = pct("c", 1000, { code: "SAVE10" });
  const price = (p: Promotion, extra = {}) => engine([p]).price(ctxFor([line("A", 1, 10000)], extra));

  it("a coupon needs its code, matched case-insensitively", () => {
    expect(price(coupon).discountTotal.amount).toBe(0);
    expect(price(coupon, { couponCodes: [" save10 "] }).discountTotal.amount).toBe(1000);
  });
  it("reports unknown codes", () => {
    expect(price(coupon, { couponCodes: ["NOPE"] }).rejectedCodes).toEqual([{ code: "NOPE", reason: "unknown_code" }]);
  });
  it("honours the date window: start inclusive, end exclusive", () => {
    const p = pct("w", 1000, { code: "W", startsAt: new Date("2026-06-15T12:00:00Z"), endsAt: new Date("2026-06-20T00:00:00Z") });
    const at = (s: string) => price(p, { couponCodes: ["W"], at: new Date(s) });
    expect(at("2026-06-15T11:59:59Z").rejectedCodes[0]?.reason).toBe("not_started");
    expect(at("2026-06-15T12:00:00Z").discountTotal.amount).toBe(1000);
    expect(at("2026-06-20T00:00:00Z").rejectedCodes[0]?.reason).toBe("expired");
  });
  it("enforces total and per-customer caps", () => {
    const p = pct("cap", 1000, { code: "CAP", maxUses: 100, maxUsesPerCustomer: 1 });
    expect(price(p, { couponCodes: ["CAP"], usage: { cap: { total: 100, byCustomer: 0 } } }).rejectedCodes[0]?.reason).toBe("usage_exhausted");
    expect(price(p, { couponCodes: ["CAP"], usage: { cap: { total: 5, byCustomer: 1 } } }).rejectedCodes[0]?.reason).toBe("customer_limit_reached");
    expect(price(p, { couponCodes: ["CAP"], usage: { cap: { total: 5, byCustomer: 0 } } }).discountTotal.amount).toBe(1000);
  });
  it("enforces a minimum subtotal on the targeted items", () => {
    const p = pct("min", 1000, { code: "MIN", minSubtotal: usd(20000) });
    expect(price(p, { couponCodes: ["MIN"] }).rejectedCodes[0]?.reason).toBe("minimum_not_met");
  });
  it("rejects invalid promotion settings up front", () => {
    expect(() => engine([pct("bad", 0)])).toThrow(PricingError);
    expect(() => engine([pct("bad", 10001)])).toThrow(PricingError);
    expect(() => engine([pct("d", 100), pct("d", 100)])).toThrow(/duplicate/);
    expect(() => engine([pct("a", 100, { code: "X" }), pct("b", 100, { code: "x" })])).toThrow(/duplicate code/);
  });
});

describe("stacking", () => {
  it("stackable promotions compound on what is left: 10% then 10% is 19%", () => {
    const r = engine([pct("a", 1000, { priority: 2 }), pct("b", 1000, { priority: 1 })]).price(ctxFor([line("A", 1, 10000)]));
    expect(r.discountTotal.amount).toBe(1900);
    expect(r.appliedPromotions.map((p) => p.id)).toEqual(["a", "b"]);
  });
  it("only the best promotion in a group applies", () => {
    const r = engine([pct("small", 500, { group: "g" }), pct("big", 2000, { group: "g" })]).price(ctxFor([line("A", 1, 10000)]));
    expect(r.appliedPromotions.map((p) => p.id)).toEqual(["big"]);
    expect(r.discountTotal.amount).toBe(2000);
  });
  it("an exclusive promotion wins only when it beats the stacked total", () => {
    const stack = [pct("a", 1000), pct("b", 1000)]; // 1900 on 10000
    const lines = [line("A", 1, 10000)];
    const weak = engine([...stack, pct("x", 1500, { exclusive: true, code: "X" })]).price(ctxFor(lines, { couponCodes: ["X"] }));
    expect(weak.discountTotal.amount).toBe(1900);
    expect(weak.rejectedCodes).toEqual([{ code: "X", reason: "not_applied" }]);
    const strong = engine([...stack, pct("x", 3000, { exclusive: true, code: "X" })]).price(ctxFor(lines, { couponCodes: ["X"] }));
    expect(strong.discountTotal.amount).toBe(3000);
    expect(strong.appliedPromotions.map((p) => p.id)).toEqual(["x"]);
  });
  it("gives the same answer whatever order promotions are listed in", () => {
    const promos = [
      pct("a", 1000, { priority: 3 }),
      pct("b", 700, { priority: 3, group: "g" }),
      pct("c", 1200, { priority: 1, group: "g" }),
      pct("d", 2500, { exclusive: true }),
      { id: "e", name: "e", priority: 2, effect: { type: "fixed", amount: usd(333), target: { kind: "all" } } } as Promotion,
    ];
    const lines = [line("A", 3, 1234), line("B", 2, 999)];
    const expected = JSON.stringify(engine(promos).price(ctxFor(lines)));
    fc.assert(
      fc.property(fc.shuffledSubarray(promos, { minLength: promos.length, maxLength: promos.length }), (shuffled) => {
        expect(JSON.stringify(engine(shuffled).price(ctxFor(lines)))).toBe(expected);
      }),
    );
  });
});
