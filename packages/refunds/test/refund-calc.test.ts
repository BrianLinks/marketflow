import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { money } from "@marketflow/money";
import { calculateRefund, DEFAULT_POLICY, type PaidOrder, RefundError } from "../src/index.js";
import { exclusiveOrder, inclusiveOrder, usd } from "./helpers.js";

const none = { returned: {}, shippingRefunded: false };
const resell = (sku: string, qty: number) => ({ sku, qty, condition: "resellable" as const });

describe("refund amounts", () => {
  it("one unit of A: charged 1160 split 3 ways gives 387 (tax 54, goods 333)", () => {
    const b = calculateRefund(exclusiveOrder(), none, [resell("A", 1)], DEFAULT_POLICY);
    expect(b.lines).toEqual([{ sku: "A", qty: 1, goods: 333, tax: 54, total: 387 }]);
    expect(b.shipping).toBeNull(); // not the last unit, so shipping stays with the shop
    expect(b.netRefund).toBe(387);
  });

  it("returning everything refunds exactly what was paid, shipping included", () => {
    const b = calculateRefund(exclusiveOrder(), none, [resell("A", 3), resell("B", 1)], DEFAULT_POLICY);
    expect(b.shipping).toEqual({ goods: 300, tax: 48, total: 348 });
    expect(b.gross).toBe(2088);
    expect(b.netRefund).toBe(2088);
  });

  it("inclusive pricing: tax is carved out of the charged amount", () => {
    const b = calculateRefund(inclusiveOrder(), none, [resell("B", 1)], DEFAULT_POLICY);
    expect(b.lines).toEqual([{ sku: "B", qty: 1, goods: 500, tax: 80, total: 580 }]);
  });

  it("restocking fee applies to returned goods only, never to tax or shipping", () => {
    const policy = { ...DEFAULT_POLICY, restockingFeeBps: 1000 };
    const b = calculateRefund(exclusiveOrder(), none, [resell("B", 1)], policy);
    expect(b.restockingFee).toBe(50); // 10% of 500 goods
    expect(b.gross).toBe(580);
    expect(b.netRefund).toBe(530);
  });

  it("later returns continue where earlier ones stopped", () => {
    const first = calculateRefund(exclusiveOrder(), none, [resell("A", 1)], DEFAULT_POLICY);
    const second = calculateRefund(exclusiveOrder(), { returned: { A: 1 }, shippingRefunded: false }, [resell("A", 2)], DEFAULT_POLICY);
    expect(first.lines[0]?.total).toBe(387);
    expect(second.lines[0]?.total).toBe(773); // 387 + 386, so 387 + 773 = 1160
  });

  it("refunds shipping on the final return only, and only once", () => {
    const progress = { returned: { A: 3 }, shippingRefunded: false };
    expect(calculateRefund(exclusiveOrder(), progress, [resell("B", 1)], DEFAULT_POLICY).shipping?.total).toBe(348);
    const refunded = { returned: { A: 3 }, shippingRefunded: true };
    expect(calculateRefund(exclusiveOrder(), refunded, [resell("B", 1)], DEFAULT_POLICY).shipping).toBeNull();
    const keep = { ...DEFAULT_POLICY, refundShippingOnFullReturn: false };
    expect(calculateRefund(exclusiveOrder(), progress, [resell("B", 1)], keep).shipping).toBeNull();
  });

  it("merges repeated SKUs in one request", () => {
    const b = calculateRefund(exclusiveOrder(), none, [resell("A", 1), resell("A", 1)], DEFAULT_POLICY);
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]?.qty).toBe(2);
  });
});

describe("rejections", () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
      return "ok";
    } catch (e) {
      return e instanceof RefundError ? e.code : "other";
    }
  };
  it("rejects over-returns, unknown SKUs, empty and invalid requests", () => {
    expect(code(() => calculateRefund(exclusiveOrder(), none, [resell("A", 4)], DEFAULT_POLICY))).toBe("OVER_RETURN");
    expect(code(() => calculateRefund(exclusiveOrder(), { returned: { A: 3 }, shippingRefunded: false }, [resell("A", 1)], DEFAULT_POLICY))).toBe("OVER_RETURN");
    expect(code(() => calculateRefund(exclusiveOrder(), none, [resell("ZZ", 1)], DEFAULT_POLICY))).toBe("INVALID_INPUT");
    expect(code(() => calculateRefund(exclusiveOrder(), none, [], DEFAULT_POLICY))).toBe("INVALID_INPUT");
    expect(code(() => calculateRefund(exclusiveOrder(), none, [resell("A", 0)], DEFAULT_POLICY))).toBe("INVALID_INPUT");
  });
});

describe("property: split returns always add back to what was paid", () => {
  const orderArb = fc.record({
    qty: fc.integer({ min: 1, max: 12 }),
    net: fc.integer({ min: 0, max: 1_000_000 }),
    taxPct: fc.integer({ min: 0, max: 30 }),
    shipping: fc.integer({ min: 0, max: 5000 }),
    inclusive: fc.boolean(),
  });

  it("any way of splitting the units refunds exactly the total paid", () => {
    fc.assert(
      fc.property(orderArb, fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 12 }), (o, chunks, ) => {
        const tax = Math.floor((o.net * o.taxPct) / 100);
        const shipTax = Math.floor((o.shipping * o.taxPct) / 100);
        const charged = (o.inclusive ? o.net : o.net + tax) + (o.inclusive ? o.shipping : o.shipping + shipTax);
        const order: PaidOrder = {
          orderId: "p", currency: "USD", taxInclusive: o.inclusive,
          lines: [{ sku: "X", qty: o.qty, net: usd(o.net), tax: usd(tax) }],
          shipping: usd(o.shipping), shippingTax: usd(shipTax), totalPaid: money(charged, "USD"),
        };
        // Cut the units into the random chunk sizes, cap at what is left.
        let returned = 0;
        let refunded = 0;
        let shippingDone = false;
        for (const c of chunks) {
          const take = Math.min(c, o.qty - returned);
          if (take <= 0) break;
          const b = calculateRefund(order, { returned: { X: returned }, shippingRefunded: shippingDone }, [resell("X", take)], DEFAULT_POLICY);
          expect(b.goodsTotal + b.taxTotal).toBe(b.gross);
          refunded += b.netRefund;
          if (b.shipping) shippingDone = true;
          returned += take;
        }
        if (returned < o.qty) {
          const b = calculateRefund(order, { returned: { X: returned }, shippingRefunded: shippingDone }, [resell("X", o.qty - returned)], DEFAULT_POLICY);
          refunded += b.netRefund;
        }
        expect(refunded).toBe(charged);
      }),
      { numRuns: 300 },
    );
  });
});
