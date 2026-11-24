import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { PromotionBody } from "../src/api/types.js";
import { blankForm, buildPromotion, dateToIso, describeOffer, describeWindow, formFromPromotion, isoToDate, parsePercentInput, type PromoForm } from "../src/lib/promo.js";

const fill = (extra: Partial<PromoForm>): PromoForm => ({ ...blankForm(), name: "Spring sale", percent: "10", ...extra });
const body = (extra: Partial<PromoForm>) => {
  const r = buildPromotion(fill(extra));
  if (!r.ok) throw new Error(r.problems.join(" | "));
  return r.body;
};
const problems = (extra: Partial<PromoForm>) => {
  const r = buildPromotion(fill(extra));
  return r.ok ? [] : r.problems;
};

describe("typing a percentage", () => {
  it.each([["10", 1000], ["12.5", 1250], ["0.01", 1], ["100", 10000], ["99.99", 9999], [" 7 ", 700]])("%s is %s basis points", (text, bps) => {
    expect(parsePercentInput(text)).toBe(bps);
  });
  it.each(["", "0", "0.00", "100.01", "101", "1000", "abc", "1,5", ".5", "5.", "-5", "1e1", "10%", "12.345"])("rejects %j", (text) => {
    expect(parsePercentInput(text)).toBeNull();
  });
  it("property: showing a value and reading it back never changes it", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 10000 }), (bps) => {
      expect(parsePercentInput(String(+(bps / 100).toFixed(2)))).toBe(bps);
    }));
  });
});

describe("dates", () => {
  it("a promotion starts at the beginning of its first day and 'ends on' a day means it stays on through that day", () => {
    expect(dateToIso("2026-07-01", "start")).toBe("2026-07-01T00:00:00.000Z");
    expect(dateToIso("2026-07-14", "end")).toBe("2026-07-15T00:00:00.000Z");
  });
  it("rolls over month ends, year ends and leap days", () => {
    expect(dateToIso("2026-06-30", "end")).toBe("2026-07-01T00:00:00.000Z");
    expect(dateToIso("2026-12-31", "end")).toBe("2027-01-01T00:00:00.000Z");
    expect(dateToIso("2028-02-28", "end")).toBe("2028-02-29T00:00:00.000Z");
    expect(dateToIso("2026-02-28", "end")).toBe("2026-03-01T00:00:00.000Z");
  });
  it.each(["2026-02-30", "2026-13-01", "2026-00-10", "2026-1-1", "26-01-01", "", "tomorrow", "2026-02-29"])("rejects %j", (text) => {
    expect(dateToIso(text, "start")).toBeNull();
  });
  it("property: a picked date always comes back as the same date", () => {
    const date = fc.date({ min: new Date("2001-01-01"), max: new Date("2099-12-30"), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));
    fc.assert(fc.property(date, fc.constantFrom("start" as const, "end" as const), (d, edge) => {
      expect(isoToDate(dateToIso(d, edge) as string, edge)).toBe(d);
    }));
  });
});

describe("building a promotion from the form", () => {
  it("a percentage off everything", () => {
    expect(body({})).toEqual({ name: "Spring sale", priority: 0, effect: { type: "percent", bps: 1000, target: { kind: "all" } } });
  });
  it("an amount off, in whole cents", () => {
    expect(body({ kind: "fixed", fixed: "5.50" }).effect).toEqual({ type: "fixed", amountMinor: 550, target: { kind: "all" } });
  });
  it("buy some, get some discounted (100 means free)", () => {
    expect(body({ kind: "bogo", buyQty: "2", getQty: "1", getPercent: "100" }).effect).toEqual({ type: "bogo", buyQty: 2, getQty: 1, getBps: 10000, target: { kind: "all" } });
    expect(body({ kind: "bogo", buyQty: "3", getQty: "1", getPercent: "50" }).effect).toMatchObject({ getBps: 5000 });
  });
  it("trims the name and code, and leaves optional things out when they are empty", () => {
    const b = body({ name: "  Spring sale  ", code: " SPRING10 " });
    expect(b).toMatchObject({ name: "Spring sale", code: "SPRING10" });
    expect(Object.keys(body({}))).toEqual(["name", "priority", "effect"]);
  });
  it("SKUs are upper-cased, split on commas and spaces, and listed once each", () => {
    expect(body({ target: "skus", skus: "tee-red, TEE-RED  tee-blue,\nmug-1" }).effect.target).toEqual({ kind: "skus", skus: ["TEE-RED", "TEE-BLUE", "MUG-1"] });
  });
  it("categories come from the chosen boxes", () => {
    expect(body({ target: "categories", categories: ["cat_a", "cat_b"] }).effect.target).toEqual({ kind: "categories", categories: ["cat_a", "cat_b"] });
  });
  it("limits, minimum spend, dates, grouping and priority", () => {
    const b = body({ minSubtotal: "50", maxUses: "100", maxPerCustomer: "1", startsOn: "2026-07-01", endsOn: "2026-07-14", exclusive: true, group: " seasonal ", priority: "-5" });
    expect(b).toMatchObject({ minSubtotalMinor: 5000, maxUses: 100, maxUsesPerCustomer: 1, startsAt: "2026-07-01T00:00:00.000Z", endsAt: "2026-07-15T00:00:00.000Z", exclusive: true, group: "seasonal", priority: -5 });
  });
  it("one day long is allowed: first and last day the same", () => {
    expect(body({ startsOn: "2026-07-01", endsOn: "2026-07-01" })).toMatchObject({ startsAt: "2026-07-01T00:00:00.000Z", endsAt: "2026-07-02T00:00:00.000Z" });
  });

  it("explains every problem at once", () => {
    const p = problems({ name: " ", code: "has space", percent: "0", target: "skus", skus: "", minSubtotal: "x", maxUses: "0", maxPerCustomer: "1.5", startsOn: "2026-07-10", endsOn: "2026-07-01", priority: "5000" });
    expect(p).toEqual(expect.arrayContaining([
      expect.stringContaining("name"), expect.stringContaining("spaces"), expect.stringContaining("percentage"), expect.stringContaining("SKU"),
      expect.stringContaining("Minimum spend"), expect.stringContaining("Total uses"), expect.stringContaining("Uses per customer"), expect.stringContaining("before the first day"), expect.stringContaining("Priority"),
    ]));
    expect(p.length).toBeGreaterThanOrEqual(9);
  });
  it.each([
    ["a percentage over 100", { percent: "100.01" }],
    ["a free amount", { kind: "fixed" as const, fixed: "0" }],
    ["an amount that is not money", { kind: "fixed" as const, fixed: "1,000" }],
    ["buying nothing", { kind: "bogo" as const, buyQty: "0" }],
    ["discounting nothing", { kind: "bogo" as const, getQty: "0" }],
    ["a bad SKU", { target: "skus" as const, skus: "ok-1, bad sku!" }],
    ["no category chosen", { target: "categories" as const, categories: [] }],
    ["a date that does not exist", { startsOn: "2026-02-30" }],
    ["an over-long name", { name: "x".repeat(101) }],
    ["an over-long code", { code: "X".repeat(33) }],
  ])("refuses %s", (_why, extra) => {
    expect(problems(extra).length).toBeGreaterThan(0);
  });

  it("property: any promotion, loaded into the form and built again, comes back identical", () => {
    const target = fc.oneof(
      fc.constant({ kind: "all" as const }),
      fc.uniqueArray(fc.stringMatching(/^[A-Z0-9][A-Z0-9-]{1,10}$/), { minLength: 1, maxLength: 4 }).map((skus) => ({ kind: "skus" as const, skus })),
      fc.uniqueArray(fc.stringMatching(/^cat_[a-z0-9]{1,8}$/), { minLength: 1, maxLength: 3 }).map((categories) => ({ kind: "categories" as const, categories })),
    );
    const effect = fc.oneof(
      fc.record({ type: fc.constant("percent" as const), bps: fc.integer({ min: 1, max: 10000 }), target }),
      fc.record({ type: fc.constant("fixed" as const), amountMinor: fc.integer({ min: 1, max: 999_999 }), target }),
      fc.record({ type: fc.constant("bogo" as const), buyQty: fc.integer({ min: 1, max: 50 }), getQty: fc.integer({ min: 1, max: 50 }), getBps: fc.integer({ min: 1, max: 10000 }), target }),
    );
    const day = fc.date({ min: new Date("2020-01-01"), max: new Date("2090-01-01"), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));
    const promo = fc.record(
      {
        name: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,30}[A-Za-z0-9]$/),
        code: fc.stringMatching(/^[A-Z0-9]{1,20}$/),
        priority: fc.integer({ min: -1000, max: 1000 }),
        exclusive: fc.constant(true),
        group: fc.stringMatching(/^[a-z]{1,10}$/),
        maxUses: fc.integer({ min: 1, max: 100000 }),
        maxUsesPerCustomer: fc.integer({ min: 1, max: 100 }),
        minSubtotalMinor: fc.integer({ min: 0, max: 99_999_999 }),
        startsAt: day.map((d) => dateToIso(d, "start") as string),
        effect,
      },
      { requiredKeys: ["name", "priority", "effect"] },
    );
    fc.assert(fc.property(promo, (p) => {
      const original = p as PromotionBody;
      const again = buildPromotion(formFromPromotion(original));
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.body).toEqual({ ...original, ...(original.minSubtotalMinor === 0 ? {} : {}) });
    }));
  });
});

describe("describing a promotion", () => {
  it("the offer in plain words", () => {
    const all = { kind: "all" as const };
    expect(describeOffer({ type: "percent", bps: 1000, target: all })).toBe("10% off everything");
    expect(describeOffer({ type: "percent", bps: 1250, target: { kind: "skus", skus: ["A-1"] } })).toBe("12.5% off 1 item");
    expect(describeOffer({ type: "fixed", amountMinor: 500, target: { kind: "categories", categories: ["a", "b"] } })).toBe("$5.00 off 2 categories");
    expect(describeOffer({ type: "bogo", buyQty: 2, getQty: 1, getBps: 10000, target: all })).toBe("Buy 2, get 1 free on everything");
    expect(describeOffer({ type: "bogo", buyQty: 1, getQty: 1, getBps: 5000, target: all })).toBe("Buy 1, get 1 50% off on everything");
  });
  it("when it is on, showing the last day as people think of it", () => {
    expect(describeWindow({})).toBe("Always on");
    expect(describeWindow({ startsAt: "2026-07-01T00:00:00.000Z", endsAt: "2026-07-15T00:00:00.000Z" })).toBe("1 Jul 2026 – 14 Jul 2026");
    expect(describeWindow({ startsAt: "2026-07-01T00:00:00.000Z" })).toBe("From 1 Jul 2026");
    expect(describeWindow({ endsAt: "2026-07-15T00:00:00.000Z" })).toBe("Until 14 Jul 2026");
  });
});
