import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { barChartLayout, niceScale } from "../src/lib/chart.js";

describe("axis scale", () => {
  it("picks round tops and steps", () => {
    expect(niceScale(1153)).toEqual({ max: 1250, step: 250 });
    expect(niceScale(12000)).toEqual({ max: 12500, step: 2500 }); // 12,000 is not a multiple of 2,500, so the axis rounds up
    expect(niceScale(7)).toEqual({ max: 8, step: 2 });
    expect(niceScale(0)).toEqual({ max: 1, step: 1 });
    expect(niceScale(-5)).toEqual({ max: 1, step: 1 });
  });
  it("never produces NaN, even for absurdly small or huge values (a regression found by the property test)", () => {
    for (const v of [5e-324, 1e-12, 1e-9, Number.MIN_VALUE, Infinity, NaN]) {
      const { max, step } = niceScale(v);
      expect(Number.isFinite(max) && Number.isFinite(step) && step > 0, String(v)).toBe(true);
    }
    expect(barChartLayout([5e-324, 3, 0], 680, 300).bars.every((b) => Number.isFinite(b.y) && Number.isFinite(b.height))).toBe(true);
  });
  it("property: the top always covers the data, with a sensible number of lines", () => {
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 1e9, noNaN: true }), (v) => {
        const { max, step } = niceScale(v);
        expect(max).toBeGreaterThanOrEqual(v - 1e-9);
        expect(max / step).toBeLessThanOrEqual(8);
        expect(max / step).toBeGreaterThanOrEqual(1);
      }),
    );
  });
});

describe("bar chart geometry", () => {
  const W = 680, H = 300;
  it("zero days have no bar and the tallest day reaches about the top gridline", () => {
    const l = barChartLayout([0, 50, 100], W, H);
    expect(l.bars[0]?.height).toBe(0);
    expect(l.bars[2]?.height).toBeGreaterThan((l.bars[1]?.height ?? 0) * 1.9);
    expect(l.ticks[0]).toMatchObject({ value: 0, y: l.plot.bottom });
    expect(l.ticks[l.ticks.length - 1]?.value).toBe(l.max);
  });
  it("negative days are flagged and given no height", () => {
    const l = barChartLayout([10, -5], W, H);
    expect(l.bars[1]).toMatchObject({ negative: true, height: 0 });
  });
  it("an empty month still has a valid chart", () => {
    const l = barChartLayout(Array(30).fill(0), W, H);
    expect(l.bars.every((b) => b.height === 0)).toBe(true);
    expect(l.max).toBe(1);
  });
  it("property: every bar stays inside the plot, heights are proportional, and bars never overlap", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: -1000, max: 1e6, noNaN: true }), { minLength: 1, maxLength: 31 }), (values) => {
        const l = barChartLayout(values, W, H);
        expect(l.bars).toHaveLength(values.length);
        l.bars.forEach((b, i) => {
          expect(b.x).toBeGreaterThanOrEqual(l.plot.left - 1e-6);
          expect(b.x + b.width).toBeLessThanOrEqual(l.plot.right + 1e-6);
          expect(b.y).toBeGreaterThanOrEqual(l.plot.top - 1e-6);
          expect(b.y + b.height).toBeCloseTo(l.plot.bottom, 6);
          const v = values[i] ?? 0;
          expect(b.height).toBeCloseTo(v > 0 ? (v / l.max) * (l.plot.bottom - l.plot.top) : 0, 6);
          const next = l.bars[i + 1];
          if (next) expect(b.x + b.width).toBeLessThanOrEqual(next.x + 1e-6);
        });
        for (let i = 1; i < l.ticks.length; i++) expect((l.ticks[i]?.y ?? 0)).toBeLessThan(l.ticks[i - 1]?.y ?? 0);
      }),
    );
  });
});
