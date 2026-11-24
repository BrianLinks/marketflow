import { describe, expect, it } from "vitest";
import { openDatabase } from "@marketflow/storage";
import { seedDemoData } from "../src/seed.js";

const NOW = new Date("2026-06-17T12:00:00Z");

describe("the demo data generator", () => {
  it("plays a believable month through the real rules, and the books balance", async () => {
    const s = await seedDemoData(openDatabase(), { now: NOW, days: 30, customers: 50, seed: 3 });
    expect(s.books).toEqual({ balanced: true, problems: [] });
    for (const state of ["cart", "reserved", "paid", "fulfilled", "cancelled"]) expect(s.ordersByState[state], state).toBeGreaterThan(0);
    expect(s.netSales).toBeGreaterThan(0);
    // Running out of a fast seller before the reorder arrives is realistic. Nothing else may go wrong:
    // an expired hold or an invalid state here would mean a real business rule is broken.
    expect(Object.keys(s.skippedFlows).filter((code) => code !== "INSUFFICIENT_STOCK")).toEqual([]);
    expect(s.skus).toBe(25);
    expect(s.purchaseOrders.received).toBeGreaterThan(0);
  }, 30_000);

  it("is repeatable: the same seed gives the same shop, a different seed a different one", async () => {
    const run = (seed: number) => seedDemoData(openDatabase(), { now: NOW, days: 14, customers: 20, seed });
    const [a, b, c] = [await run(5), await run(5), await run(6)];
    expect(a).toEqual(b);
    expect(c.netSales).not.toBe(a.netSales);
  }, 30_000);

  it("honours its size options", async () => {
    const small = await seedDemoData(openDatabase(), { now: NOW, days: 7, customers: 12, seed: 1 });
    const big = await seedDemoData(openDatabase(), { now: NOW, days: 21, customers: 12, seed: 1 });
    expect(small.customers).toBe(12);
    const orders = (s: typeof small) => Object.values(s.ordersByState).reduce((x, y) => x + y, 0);
    expect(orders(big)).toBeGreaterThan(orders(small));
  }, 30_000);

  it("refuses to pile data onto a shop that already has products", async () => {
    const db = openDatabase();
    await seedDemoData(db, { now: NOW, days: 3, customers: 5, seed: 1 });
    await expect(seedDemoData(db, { now: NOW, days: 3, customers: 5, seed: 1 })).rejects.toThrow(/already has products/);
  }, 30_000);
});
