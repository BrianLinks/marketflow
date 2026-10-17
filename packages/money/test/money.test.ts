import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  add, allocate, money, MoneyError, multiplyRatio, negate, roundHalfEvenDiv, subtract,
} from "../src/index.js";

const usd = (n: number) => money(n, "USD");

describe("construction", () => {
  it("rejects fractional amounts", () => {
    expect(() => usd(10.5)).toThrow(MoneyError);
  });
  it("rejects bad currency codes", () => {
    expect(() => money(1, "usd")).toThrow(MoneyError);
  });
  it("normalizes negative zero", () => {
    expect(Object.is(negate(usd(0)).amount, 0)).toBe(true);
  });
});

describe("arithmetic", () => {
  it("adds and subtracts exactly", () => {
    expect(add(usd(10), usd(20)).amount).toBe(30);
    expect(subtract(usd(10), usd(20)).amount).toBe(-10);
  });
  it("refuses mixed currencies", () => {
    expect(() => add(usd(1), money(1, "KES"))).toThrow(/mismatch/);
  });
  it("does not drift where floats would (0.1 + 0.2)", () => {
    expect(add(usd(10), usd(20)).amount).toBe(30);
  });
});

describe("half-even rounding", () => {
  it.each([
    [5n, 2n, 2n], // 2.5 -> 2
    [7n, 2n, 4n], // 3.5 -> 4
    [-5n, 2n, -2n],
    [-7n, 2n, -4n],
    [10n, 4n, 2n], // 2.5 -> 2
    [11n, 4n, 3n], // 2.75 -> 3
    [9n, 3n, 3n],
  ])("%s / %s = %s", (n, d, expected) => {
    expect(roundHalfEvenDiv(n, d)).toBe(expected);
  });

  it("applies a 16% tax to 1999 cents exactly", () => {
    // 1999 * 16 / 100 = 319.84 -> 320
    expect(multiplyRatio(usd(1999), 16, 100).amount).toBe(320);
  });

  it("is odd-symmetric", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e9, max: 1e9 }), fc.integer({ min: 1, max: 1e6 }), (n, d) => {
        expect(roundHalfEvenDiv(BigInt(-n), BigInt(d))).toBe(-roundHalfEvenDiv(BigInt(n), BigInt(d)));
      }),
    );
  });

  it("stays within half a unit of the exact quotient", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e9, max: 1e9 }), fc.integer({ min: 1, max: 1e6 }), (n, d) => {
        const q = Number(roundHalfEvenDiv(BigInt(n), BigInt(d)));
        expect(Math.abs(q - n / d)).toBeLessThanOrEqual(0.5 + 1e-9);
      }),
    );
  });
});

describe("allocate", () => {
  it("splits 100 three ways as 34/33/33", () => {
    expect(allocate(usd(100), [1, 1, 1]).map((m) => m.amount)).toEqual([34, 33, 33]);
  });
  it("respects weights", () => {
    expect(allocate(usd(100), [70, 30]).map((m) => m.amount)).toEqual([70, 30]);
  });
  it("handles negative totals symmetrically", () => {
    expect(allocate(usd(-100), [1, 1, 1]).map((m) => m.amount)).toEqual([-34, -33, -33]);
  });
  it("gives zero-weight lines nothing", () => {
    expect(allocate(usd(10), [0, 1, 0]).map((m) => m.amount)).toEqual([0, 10, 0]);
  });
  it("rejects all-zero or empty weights", () => {
    expect(() => allocate(usd(10), [0, 0])).toThrow(MoneyError);
    expect(() => allocate(usd(10), [])).toThrow(MoneyError);
  });

  const total = fc.integer({ min: -1e9, max: 1e9 });
  const weights = fc
    .array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 12 })
    .filter((w) => w.some((x) => x > 0));

  it("always sums exactly to the total", () => {
    fc.assert(
      fc.property(total, weights, (t, w) => {
        const parts = allocate(usd(t), w);
        expect(parts.reduce((s, p) => s + p.amount, 0)).toBe(t);
      }),
    );
  });

  it("never gives a part more than 1 unit off its exact share", () => {
    fc.assert(
      fc.property(total, weights, (t, w) => {
        const sum = w.reduce((s, x) => s + x, 0);
        allocate(usd(t), w).forEach((p, i) => {
          expect(Math.abs(p.amount - (t * (w[i] ?? 0)) / sum)).toBeLessThan(1 + 1e-6);
        });
      }),
    );
  });
});
