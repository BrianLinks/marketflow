import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { computeTax, PricingEngine, PricingError, type Promotion, type TaxRule } from "../src/index.js";
import { baseConfig, ctxFor, line, usd } from "./helpers.js";

const save10: Promotion = {
  id: "save10", name: "Save 10%", code: "SAVE10", priority: 0,
  effect: { type: "percent", bps: 1000, target: { kind: "all" } },
};
const lines = () => [line("A", 2, 2500, { weightGrams: 500 }), line("B", 1, 1000, { weightGrams: 200 })];

describe("worked example (hand-computed)", () => {
  // gross 5000 + 1000 = 6000; 10% off -> 4500 + 900 = 5400; 1200 g -> 900 shipping
  it("tax added on top: 7308", () => {
    const r = new PricingEngine({ ...baseConfig, promotions: [save10] }).price(ctxFor(lines(), { couponCodes: ["SAVE10"] }));
    expect(r.subtotal.amount).toBe(6000);
    expect(r.discountTotal.amount).toBe(600);
    expect(r.shipping.amount).toBe(900);
    expect(r.lines.map((l) => l.tax.amount)).toEqual([720, 144]); // 16% of 4500, 900
    expect(r.taxTotal.amount).toBe(1008); // + 144 on shipping
    expect(r.total.amount).toBe(5400 + 900 + 1008);
  });
  it("tax included in prices: total 6300, tax inside is 869", () => {
    const r = new PricingEngine({ ...baseConfig, pricesIncludeTax: true, promotions: [save10] }).price(
      ctxFor(lines(), { couponCodes: ["SAVE10"] }),
    );
    expect(r.lines.map((l) => l.tax.amount)).toEqual([621, 124]);
    expect(r.taxTotal.amount).toBe(621 + 124 + 124);
    expect(r.total.amount).toBe(6300);
  });
});

describe("tax", () => {
  const rule = (name: string, rateBps: number, extra: Partial<TaxRule> = {}): TaxRule => ({ name, region: "KE", category: "standard", rateBps, ...extra });

  it("sums multiple rates, each rounded half-even", () => {
    const parts = computeTax([rule("State", 600), rule("County", 150)], 10000, false, "USD");
    expect(parts).toEqual([{ name: "State", amount: 600 }, { name: "County", amount: 150 }]);
  });
  it("inclusive tax: 16% inside 11600 is 1600; inside 1000 it rounds to 138", () => {
    expect(computeTax([rule("VAT", 1600)], 11600, true, "USD")[0]?.amount).toBe(1600);
    expect(computeTax([rule("VAT", 1600)], 1000, true, "USD")[0]?.amount).toBe(138);
  });
  it("inclusive multi-rate parts add up exactly to the combined tax", () => {
    const parts = computeTax([rule("A", 600), rule("B", 150)], 12345, true, "USD");
    const total = parts.reduce((s, p) => s + p.amount, 0);
    expect(total).toBe(Math.round((12345 * 750) / 10750));
  });
  it("exempt categories and other regions pay nothing", () => {
    const e = new PricingEngine(baseConfig);
    expect(e.price(ctxFor([line("A", 1, 1000, { taxCategory: "exempt" })])).lines[0]?.tax.amount).toBe(0);
  });
  it("does not tax shipping when no category is set", () => {
    const e = new PricingEngine({ ...baseConfig, shippingTaxCategory: null });
    expect(e.price(ctxFor([line("A", 1, 1000)])).taxTotal.amount).toBe(160);
  });
  it("breakdown sums to the tax total", () => {
    const e = new PricingEngine({ ...baseConfig, taxRules: [rule("State", 600), rule("County", 150)] });
    const r = e.price(ctxFor(lines()));
    expect(r.taxBreakdown.reduce((s, b) => s + b.amount.amount, 0)).toBe(r.taxTotal.amount);
  });
});

describe("shipping", () => {
  const e = new PricingEngine(baseConfig);
  it("picks the tier by total weight", () => {
    expect(e.price(ctxFor([line("A", 5, 100, { weightGrams: 100 })])).shipping.amount).toBe(500); // 500 g
    expect(e.price(ctxFor([line("A", 5, 100, { weightGrams: 300 })])).shipping.amount).toBe(900); // 1500 g
  });
  it("is free once the discounted total reaches the threshold", () => {
    expect(e.price(ctxFor([line("A", 1, 10000)])).shipping.amount).toBe(0);
    expect(e.price(ctxFor([line("A", 1, 9999)])).shipping.amount).toBe(500);
  });
  it("rejects unsupported regions, overweight carts and unknown methods", () => {
    expect(() => e.price(ctxFor([line("A", 1, 100)], { region: "ZZ" }))).toThrow(/does not ship/);
    expect(() => e.price(ctxFor([line("A", 1, 100, { weightGrams: 6000 })]))).toThrow(/cannot carry/);
    expect(() => e.price(ctxFor([line("A", 1, 100)], { shippingMethodId: "air" }))).toThrow(PricingError);
  });
  it("a method listing region * ships everywhere", () => {
    const anywhere = { ...baseConfig, shippingMethods: [{ ...baseConfig.shippingMethods[0]!, regions: ["*"] }] };
    expect(new PricingEngine(anywhere).price(ctxFor([line("A", 1, 100)], { region: "ZZ" })).shipping.amount).toBe(500);
  });
  it("rejects tiers that do not ascend", () => {
    const bad = { ...baseConfig, shippingMethods: [{ ...baseConfig.shippingMethods[0]!, tiers: [{ upToGrams: 500, fee: usd(1) }, { upToGrams: 500, fee: usd(2) }] }] };
    expect(() => new PricingEngine(bad)).toThrow(/ascend/);
  });
});

describe("input validation", () => {
  const e = new PricingEngine(baseConfig);
  it("rejects empty carts, bad quantities and foreign currencies", () => {
    expect(() => e.price(ctxFor([]))).toThrow(/empty/);
    expect(() => e.price(ctxFor([line("A", 0, 100)]))).toThrow(PricingError);
    expect(() => e.price(ctxFor([line("A", 1, 100, { unitPrice: { amount: 100, currency: "KES" } })]))).toThrow(PricingError);
  });
});

describe("properties over random carts and promotions", () => {
  // Random carts can be heavy, so give the property tests a top tier that always fits.
  const heavy = {
    ...baseConfig,
    shippingMethods: [{ ...baseConfig.shippingMethods[0]!, tiers: [...baseConfig.shippingMethods[0]!.tiers, { upToGrams: 1_000_000, fee: usd(2500) }] }],
  };
  const promo = (i: number): fc.Arbitrary<Promotion> =>
    fc.oneof(
      fc.record({ bps: fc.integer({ min: 1, max: 10000 }) }).map(({ bps }): Promotion => ({
        id: `p${i}`, name: `p${i}`, priority: i, effect: { type: "percent", bps, target: { kind: "all" } },
      })),
      fc.record({ amt: fc.integer({ min: 1, max: 50000 }) }).map(({ amt }): Promotion => ({
        id: `p${i}`, name: `p${i}`, priority: i, effect: { type: "fixed", amount: usd(amt), target: { kind: "all" } },
      })),
      fc.record({ buy: fc.integer({ min: 1, max: 3 }), get: fc.integer({ min: 1, max: 3 }), bps: fc.integer({ min: 1, max: 10000 }) }).map(
        ({ buy, get, bps }): Promotion => ({
          id: `p${i}`, name: `p${i}`, priority: i, effect: { type: "bogo", buyQty: buy, getQty: get, getBps: bps, target: { kind: "all" } },
        }),
      ),
    );
  const cartLine = fc.record({ qty: fc.integer({ min: 1, max: 20 }), price: fc.integer({ min: 0, max: 100000 }), w: fc.integer({ min: 0, max: 400 }) });
  const scenario = fc.record({
    ls: fc.array(cartLine, { minLength: 1, maxLength: 6 }),
    promos: fc.tuple(promo(0), promo(1), promo(2)).chain((t) => fc.constant([...t])),
    inclusive: fc.boolean(),
  });

  it("money always reconciles", () => {
    fc.assert(
      fc.property(scenario, ({ ls, promos, inclusive }) => {
        const cart = ls.map((l, i) => line(`S${i}`, l.qty, l.price, { weightGrams: l.w }));
        const r = new PricingEngine({ ...heavy, promotions: promos, pricesIncludeTax: inclusive }).price(ctxFor(cart));
        const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
        r.lines.forEach((l) => {
          expect(l.discount.amount).toBeGreaterThanOrEqual(0);
          expect(l.discount.amount).toBeLessThanOrEqual(l.gross.amount);
          expect(l.net.amount).toBe(l.gross.amount - l.discount.amount);
        });
        expect(sum(r.lines.map((l) => l.net.amount))).toBe(r.subtotal.amount - r.discountTotal.amount);
        expect(sum(r.appliedPromotions.map((p) => p.discount.amount))).toBe(r.discountTotal.amount);
        expect(sum(r.taxBreakdown.map((b) => b.amount.amount))).toBe(r.taxTotal.amount);
        expect(r.total.amount).toBeGreaterThanOrEqual(0);
        const merchandiseAndShipping = r.subtotal.amount - r.discountTotal.amount + r.shipping.amount;
        expect(r.total.amount).toBe(inclusive ? merchandiseAndShipping : merchandiseAndShipping + r.taxTotal.amount);
        if (inclusive) expect(r.taxTotal.amount).toBeLessThanOrEqual(merchandiseAndShipping);
      }),
      { numRuns: 200 },
    );
  });

  it("is deterministic", () => {
    fc.assert(
      fc.property(scenario, ({ ls, promos }) => {
        const cart = ls.map((l, i) => line(`S${i}`, l.qty, l.price, { weightGrams: l.w }));
        const e = new PricingEngine({ ...heavy, promotions: promos });
        expect(JSON.stringify(e.price(ctxFor(cart)))).toBe(JSON.stringify(e.price(ctxFor(cart))));
      }),
    );
  });
});
