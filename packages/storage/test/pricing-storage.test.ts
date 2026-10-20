import { describe, expect, it } from "vitest";
import { createVariant } from "@marketflow/catalog";
import { money } from "@marketflow/money";
import { addItem, createOrder, type OrderQuote, transition } from "@marketflow/orders";
import { inTransaction, openDatabase, SqliteCatalogRepository, SqliteOrderRepository, SqlitePricingSettings, SqlitePromotionUsage } from "../src/index.js";
import { useTempDb } from "./helpers.js";

const at = new Date("2026-03-01T00:00:00Z");
const usd = (n: number) => money(n, "USD");

describe("promotion usage", () => {
  const tmp = useTempDb();

  it("counts other orders' redemptions, in total and per customer", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    await usage.claim("o1", "alice", [{ promotionId: "P" }], at);
    await usage.claim("o2", "alice", [{ promotionId: "P" }], at);
    await usage.claim("o3", "bob", [{ promotionId: "P" }], at);
    expect(await usage.counts(["P", "Q"], "alice", "none")).toEqual({ P: { total: 3, byCustomer: 2 }, Q: { total: 0, byCustomer: 0 } });
    expect((await usage.counts(["P"], "alice", "o1")).P).toEqual({ total: 2, byCustomer: 1 }); // o1's own claim never counts against o1
  });

  it("refuses a claim that would exceed the total cap, and writes nothing", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    expect(await usage.claim("o1", "a", [{ promotionId: "P", maxUses: 1 }], at)).toBe(true);
    expect(await usage.claim("o2", "b", [{ promotionId: "P", maxUses: 1 }], at)).toBe(false);
    expect((await usage.counts(["P"], "x", "none")).P?.total).toBe(1);
  });

  it("enforces the per-customer cap", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    const claim = (order: string, customer: string) => usage.claim(order, customer, [{ promotionId: "P", maxUsesPerCustomer: 1 }], at);
    expect(await claim("o1", "alice")).toBe(true);
    expect(await claim("o2", "alice")).toBe(false);
    expect(await claim("o3", "bob")).toBe(true);
  });

  it("takes all of an order's claims or none of them", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    await usage.claim("o1", "a", [{ promotionId: "FULL", maxUses: 1 }], at);
    const both = await usage.claim("o2", "b", [{ promotionId: "FREE" }, { promotionId: "FULL", maxUses: 1 }], at);
    expect(both).toBe(false);
    expect((await usage.counts(["FREE"], "b", "none")).FREE?.total).toBe(0); // the open one was not taken either
  });

  it("claiming twice for the same order is harmless", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    const c = [{ promotionId: "P", maxUses: 1 }];
    expect(await usage.claim("o1", "a", c, at)).toBe(true);
    expect(await usage.claim("o1", "a", c, at)).toBe(true);
    expect((await usage.counts(["P"], "a", "none")).P?.total).toBe(1);
  });

  it("releasing an order frees its uses", async () => {
    const usage = new SqlitePromotionUsage(openDatabase());
    await usage.claim("o1", "a", [{ promotionId: "P", maxUses: 1 }], at);
    await usage.release("o1");
    expect(await usage.claim("o2", "b", [{ promotionId: "P", maxUses: 1 }], at)).toBe(true);
    await usage.release("nothing-here"); // no error
  });

  it("the last use goes to exactly one of many buyers, across connections", async () => {
    const file = tmp.path();
    const a = new SqlitePromotionUsage(tmp.open(file));
    const b = new SqlitePromotionUsage(tmp.open(file));
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).claim(`o${i}`, `c${i}`, [{ promotionId: "LAST", maxUses: 5 }], at)),
    );
    expect(results.filter(Boolean)).toHaveLength(5);
    expect((await a.counts(["LAST"], "x", "none")).LAST?.total).toBe(5);
  });

  it("a second writer is held off while a claim holds the lock", () => {
    const file = tmp.path();
    const holder = tmp.open(file);
    const other = tmp.open(file);
    other.exec("PRAGMA busy_timeout = 0");
    holder.exec("BEGIN IMMEDIATE");
    expect(() => inTransaction(other, () => 1)).toThrow(/locked/);
    holder.exec("ROLLBACK");
  });
});

describe("pricing settings", () => {
  it("starts empty, then stores and replaces one document", async () => {
    const repo = new SqlitePricingSettings(openDatabase());
    expect(await repo.get()).toBeUndefined();
    await repo.save({ pricesIncludeTax: false, promotions: [{ id: "A" }] }, at);
    expect(await repo.get()).toEqual({ pricesIncludeTax: false, promotions: [{ id: "A" }] });
    await repo.save({ pricesIncludeTax: true }, at);
    expect(await repo.get()).toEqual({ pricesIncludeTax: true });
  });
});

describe("quote and variant round trips", () => {
  it("stores an order's quote with every Money value intact", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    const cart = addItem(createOrder("o1", "USD", at, "alice"), "A", 2, usd(1000));
    const quote: OrderQuote = {
      inputs: { region: "KE", shippingMethodId: "std", couponCodes: ["SAVE10"] },
      taxInclusive: false,
      lines: [{ sku: "A", qty: 2, gross: usd(2000), discount: usd(200), net: usd(1800), tax: usd(288) }],
      subtotal: usd(2000), discountTotal: usd(200), shipping: usd(500), taxTotal: usd(368), total: usd(2668),
      appliedPromotions: [{ id: "p1", name: "Save 10%", discount: usd(200) }],
      rejectedCodes: [{ code: "OLD", reason: "expired" }],
    };
    const order = transition(cart, "reserved", at, { reservationIds: ["r1"], quote });
    await repo.save(order);
    const loaded = await repo.get("o1");
    expect(loaded).toEqual(order);
    expect(loaded?.quote?.total).toEqual(usd(2668));
    expect(loaded?.quote?.appliedPromotions[0]?.discount).toEqual(usd(200));
  });

  it("an order without a quote loads with quote null", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    await repo.save(createOrder("o1", "USD", at, "alice"));
    expect((await repo.get("o1"))?.quote).toBeNull();
  });

  it("keeps a variant's weight and tax category, and defaults them for older rows", async () => {
    const db = openDatabase();
    const repo = new SqliteCatalogRepository(db);
    db.exec("INSERT INTO categories (id, body) VALUES ('c1', '{}')");
    db.exec("INSERT INTO products (id, category_id, body) VALUES ('p1', 'c1', '{}')");
    const v = createVariant("HEAVY-1", "p1", usd(500), at, {}, { weightGrams: 1200, taxCategory: "reduced" });
    await repo.saveVariant(v);
    expect(await repo.getVariant("HEAVY-1")).toMatchObject({ weightGrams: 1200, taxCategory: "reduced" });
    // A row saved before these fields existed:
    const old = { sku: "OLD-1", productId: "p1", attributes: {}, priceHistory: [{ effectiveFrom: at.toISOString(), price: { amount: 100, currency: "USD" } }] };
    db.prepare("INSERT INTO variants (sku, product_id, body) VALUES ('OLD-1', 'p1', ?)").run(JSON.stringify(old));
    expect(await repo.getVariant("OLD-1")).toMatchObject({ weightGrams: 0, taxCategory: "standard" });
  });
});
