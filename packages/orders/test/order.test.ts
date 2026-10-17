import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { money } from "@marketflow/money";
import {
  addItem, createOrder, isTerminal, type Order, OrderError, type OrderState, removeItem, subtotal,
  TRANSITIONS, transition,
} from "../src/index.js";

const at = new Date("2026-01-01T00:00:00Z");
const usd = (n: number) => money(n, "USD");
const cart = () => createOrder("o1", "USD", at);

describe("cart editing", () => {
  it("adds lines and merges the same SKU", () => {
    const o = addItem(addItem(cart(), "A", 2, usd(500)), "A", 3, usd(500));
    expect(o.lines).toEqual([{ sku: "A", qty: 5, unitPrice: usd(500) }]);
  });
  it("computes the subtotal in integer cents", () => {
    const o = addItem(addItem(cart(), "A", 3, usd(1999)), "B", 1, usd(1));
    expect(subtotal(o).amount).toBe(5998);
  });
  it("removes lines", () => {
    const o = removeItem(addItem(cart(), "A", 1, usd(100)), "A");
    expect(o.lines).toHaveLength(0);
  });
  it("rejects bad quantities, foreign currency and price changes", () => {
    expect(() => addItem(cart(), "A", 0, usd(1))).toThrow(OrderError);
    expect(() => addItem(cart(), "A", 1.5, usd(1))).toThrow(OrderError);
    expect(() => addItem(cart(), "A", 1, money(1, "KES"))).toThrow(/order is USD/);
    const o = addItem(cart(), "A", 1, usd(100));
    expect(() => addItem(o, "A", 1, usd(200))).toThrow(/different price/);
  });
  it("rejects invalid ids and currencies", () => {
    expect(() => createOrder("", "USD", at)).toThrow(OrderError);
    expect(() => createOrder("o", "dollars", at)).toThrow(OrderError);
  });
  it("cannot edit after checkout", () => {
    const o = transition(addItem(cart(), "A", 1, usd(1)), "reserved", at);
    expect(() => addItem(o, "B", 1, usd(1))).toThrow(/only a cart/);
    expect(() => removeItem(o, "A")).toThrow(OrderError);
  });
  it("does not mutate the original order", () => {
    const base = cart();
    addItem(base, "A", 1, usd(1));
    expect(base.lines).toHaveLength(0);
    expect(base.version).toBe(1);
  });
});

describe("state machine", () => {
  const states = Object.keys(TRANSITIONS) as OrderState[];
  const withState = (state: OrderState): Order => ({ ...cart(), state });

  it("allows exactly the documented moves", () => {
    for (const from of states) {
      for (const to of states) {
        const legal = TRANSITIONS[from].includes(to);
        const attempt = () => transition(withState(from), to, at);
        if (legal) expect(attempt()).toMatchObject({ state: to });
        else expect(attempt).toThrow(/cannot move/);
      }
    }
  });

  it("cancelled and returned are terminal", () => {
    expect(isTerminal("cancelled")).toBe(true);
    expect(isTerminal("returned")).toBe(true);
    expect(isTerminal("paid")).toBe(false);
  });

  it("any random sequence of attempts stays inside the graph and records each real move", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...states), { maxLength: 40 }), (targets) => {
        let order = cart();
        let moves = 0;
        for (const to of targets) {
          const before = order.state;
          try {
            order = transition(order, to, at);
            moves++;
            expect(TRANSITIONS[before]).toContain(order.state);
          } catch (e) {
            expect(e).toBeInstanceOf(OrderError);
            expect(order.state).toBe(before);
          }
          if (isTerminal(before)) expect(order.state).toBe(before);
        }
        expect(order.history).toHaveLength(moves + 1);
      }),
    );
  });
});
