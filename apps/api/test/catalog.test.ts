import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

let t: TestApp;
let staff: { token: string };
beforeEach(async () => {
  t = await createTestApp();
  staff = await t.user("staff");
});

describe("catalog", () => {
  it("staff can build a catalog; the public can browse it", async () => {
    const { productId } = await seedCatalog(t, staff.token);
    const list = await t.req("GET", "/products");
    expect(list.status).toBe(200);
    expect(list.body.products).toHaveLength(1);
    expect(list.body.products[0].variants).toEqual([
      { sku: "TEE-RED", attributes: { colour: "red" }, weightGrams: 200, taxCategory: "standard", price: { amount: 1000, currency: "USD" } },
      { sku: "TEE-BLUE", attributes: {}, weightGrams: 300, taxCategory: "reduced", price: { amount: 2500, currency: "USD" } },
    ]);
    expect((await t.req("GET", `/products/${productId}`)).status).toBe(200);
  });

  it("only staff can create products, categories and price changes", async () => {
    const customer = await t.user("customer");
    await seedCatalog(t, staff.token);
    for (const [method, url, body] of [
      ["POST", "/categories", { name: "Hats" }],
      ["POST", "/products", { name: "x", categoryId: "c", variants: [{ sku: "AB-1", priceMinor: 1 }] }],
      ["PATCH", "/variants/TEE-RED/price", { priceMinor: 1 }],
    ] as const) {
      expect((await t.req(method, url, { body })).status).toBe(401);
      expect((await t.req(method, url, { token: customer.token, body })).status).toBe(403);
    }
  });

  it("rejects bad input and unknown fields", async () => {
    const { categoryId } = await seedCatalog(t, staff.token);
    const make = (variant: object, extra: object = {}) =>
      t.req("POST", "/products", { token: staff.token, body: { name: "P", categoryId, variants: [variant], ...extra } });
    expect((await make({ sku: "NEW-1", priceMinor: -5 })).status).toBe(400);
    expect((await make({ sku: "NEW-1", priceMinor: 1.5 })).status).toBe(400);
    expect((await make({ sku: "bad sku!", priceMinor: 5 })).status).toBe(400);
    expect((await make({ sku: "NEW-1", priceMinor: 5, discount: 99 })).status).toBe(400);
    expect((await make({ sku: "NEW-1", priceMinor: 5, weightGrams: -3 })).status).toBe(400);
    expect((await make({ sku: "NEW-1", priceMinor: 5, taxCategory: "Not Valid" })).status).toBe(400);
    expect((await make({ sku: "NEW-1", priceMinor: 5 }, { isAdmin: true })).status).toBe(400);
    const none = await t.req("POST", "/products", { token: staff.token, body: { name: "P", categoryId, variants: [] } });
    expect(none.status).toBe(400);
    expect((await t.req("POST", "/products", { token: staff.token, body: { name: "P", categoryId: "cat_missing", variants: [{ sku: "NEW-1", priceMinor: 5 }] } })).status).toBe(404);
  });

  it("refuses duplicate SKUs without leaving a half-created product behind", async () => {
    const { categoryId } = await seedCatalog(t, staff.token);
    const dup = await t.req("POST", "/products", {
      token: staff.token,
      body: { name: "Clash", categoryId, variants: [{ sku: "FRESH-1", priceMinor: 100 }, { sku: "TEE-RED", priceMinor: 100 }] },
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("SKU_TAKEN");
    expect((await t.req("GET", "/inventory/FRESH-1", { token: staff.token })).status).toBe(404);
    expect((await t.req("GET", "/products")).body.products).toHaveLength(1);
    const twice = await t.req("POST", "/products", { token: staff.token, body: { name: "Twice", categoryId, variants: [{ sku: "SAME-1", priceMinor: 1 }, { sku: "SAME-1", priceMinor: 2 }] } });
    expect(twice.status).toBe(409);
  });

  it("hides deactivated products from the public", async () => {
    const { productId } = await seedCatalog(t, staff.token);
    await t.req("PATCH", `/products/${productId}`, { token: staff.token, body: { active: false } });
    expect((await t.req("GET", "/products")).body.products).toHaveLength(0);
    expect((await t.req("GET", `/products/${productId}`)).status).toBe(404);
  });

  it("price changes take effect from their date and keep history", async () => {
    await seedCatalog(t, staff.token);
    t.clock.advance(1_800_000);
    const r = await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: 1500 } });
    expect(r.status).toBe(200);
    expect(r.body.currentPrice.amount).toBe(1500);
    expect(r.body.priceHistory.map((p: { price: { amount: number } }) => p.price.amount)).toEqual([1000, 1500]);
    const future = await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: 9999, effectiveFrom: "2030-01-01T00:00:00Z" } });
    expect(future.body.currentPrice.amount).toBe(1500); // not in force yet
    expect((await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: 1, effectiveFrom: "2020-01-01T00:00:00Z" } })).status).toBe(400); // cannot rewrite the past
  });

  it("pages through products", async () => {
    const { categoryId } = await seedCatalog(t, staff.token);
    for (let i = 0; i < 3; i++) await t.req("POST", "/products", { token: staff.token, body: { name: `P${i}`, categoryId, variants: [{ sku: `PG-${i}0`, priceMinor: 100 }] } });
    expect((await t.req("GET", "/products?limit=2")).body.products).toHaveLength(2);
    expect((await t.req("GET", "/products?limit=2&offset=3")).body.products).toHaveLength(1);
    expect((await t.req("GET", "/products?limit=1000")).status).toBe(400);
  });
});

describe("inventory", () => {
  it("staff receive stock and read levels", async () => {
    await seedCatalog(t, staff.token, 5);
    const r = await t.req("POST", "/inventory/TEE-RED/receive", { token: staff.token, body: { qty: 3, ref: "po-2" } });
    expect(r).toMatchObject({ status: 201 });
    expect(r.body).toEqual({ sku: "TEE-RED", onHand: 8, reserved: 0, available: 8 });
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body.onHand).toBe(8);
  });

  it("customers cannot see or change stock", async () => {
    await seedCatalog(t, staff.token);
    const c = await t.user("customer");
    expect((await t.req("GET", "/inventory/TEE-RED", { token: c.token })).status).toBe(403);
    expect((await t.req("POST", "/inventory/TEE-RED/receive", { token: c.token, body: { qty: 1000, ref: "free" } })).status).toBe(403);
  });

  it("rejects unknown SKUs and nonsense quantities", async () => {
    await seedCatalog(t, staff.token);
    const post = (sku: string, body: object) => t.req("POST", `/inventory/${sku}/receive`, { token: staff.token, body });
    expect((await post("GHOST-1", { qty: 1, ref: "x" })).status).toBe(404);
    expect((await post("TEE-RED", { qty: 0, ref: "x" })).status).toBe(400);
    expect((await post("TEE-RED", { qty: -4, ref: "x" })).status).toBe(400);
    expect((await post("TEE-RED", { qty: 1.5, ref: "x" })).status).toBe(400);
    expect((await post("TEE-RED", { qty: 1 })).status).toBe(400);
    expect(key()).toBeTruthy();
  });
});
