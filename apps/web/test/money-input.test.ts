import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { minorToInput, parseMoneyInput } from "../src/lib/money-input.js";

describe("typing a price", () => {
  it.each([["12", 1200], ["12.5", 1250], ["12.50", 1250], ["0.05", 5], ["0", 0], ["  7.10 ", 710], ["10000000.00", 1_000_000_000]])("%s is %s cents", (text, minor) => {
    expect(parseMoneyInput(text)).toEqual({ ok: true, minor });
  });
  it.each(["", "  ", "abc", "1,000", "12.345", "-5", "+5", ".5", "5.", "1e3", "12 .50", "$12", "10000000.01", "123456789"])("rejects %j", (text) => {
    expect(parseMoneyInput(text).ok).toBe(false);
  });
  it("never goes through floating point: 0.07 + 0.01 style values stay exact", () => {
    expect(parseMoneyInput("19.99")).toEqual({ ok: true, minor: 1999 });
    expect(parseMoneyInput("0.29")).toEqual({ ok: true, minor: 29 });
    expect(parseMoneyInput("1.15")).toEqual({ ok: true, minor: 115 });
  });
  it("property: printing cents and parsing them back is lossless", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), (cents) => {
        expect(parseMoneyInput(minorToInput(cents))).toEqual({ ok: true, minor: cents });
      }),
    );
  });
});
