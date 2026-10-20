import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

const SETTINGS = {
  pricesIncludeTax: false,
  shippingTaxCategory: "standard",
  taxRules: [
    { name: "VAT", region: "KE", category: "standard", rateBps: 1600 },
    { name: "VAT reduced", region: "KE", category: "reduced", rateBps: 800 },
  ],
  shippingMethods: [
    { id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 1000, feeMinor: 500 }, { upToGrams: 5000, feeMinor: 900 }], freeOverNetMinor: 10000 },
  ],
  promotions: [
    { id: "save10", name: "Save 10%", code: "SAVE10", priority: 0, effect: { type: "percent", bps: 1000, target: { kind: "all" } } },
    { id: "once", name: "One time only", code: "ONCE", priority: 1, maxUses: 1, effect: { type: "fixed", amountMinor: 100, target: { kind: "all" } } },
  ],
};
const DEFAULTS_CHECKOUT = { region: "KE", shippingMethodId: "standard" };

let t: TestApp;
let admin: { token: string };
let staff: { token: string };
let alice: { id: string; token: string };
let bob: { id: string; token: string };

beforeEach(async () => {
  t = await createTestApp();
  admin = await t.user("admin");
  staff = await t.user("staff");
  alice = await t.user("customer", "alice");
  bob = await t.user("customer", "bob");
  await seedCatalog(t, staff.token, 10);
  const r = await t.req("PUT", "/admin/pricing", { token: admin.token, body: SETTINGS });
  expect(r.status).toBe(200);
});

const cart = async (who: { token: string }, sku = "TEE-RED", qty = 3) => {
  const id = (await t.req("POST", "/orders", { token: who.token, key: key("cart") })).body.id as string;
  await t.req("POST", `/orders/${id}/items`, { token: who.token, key: key("add"), body: { sku, qty } });
  return id;
};
const quote = (who: { token: string }, id: string, extra: object = {}) =>
  t.req("POST", `/orders/${id}/quote`, { token: who.token, body: { ...DEFAULTS_CHECKOUT, ...extra } });
const checkout = (who: { token: string }, id: string, extra: object = {}, k = key("co")) =>
  t.req("POST", `/orders/${id}/checkout`, { token: who.token, key: k, body: { ...DEFAULTS_CHECKOUT, ...extra } });

describe("pricing settings", () => {
  it("only admins change them; staff can read; customers cannot", async () => {
    expect((await t.req("PUT", "/admin/pricing", { body: SETTINGS })).status).toBe(401);
    expect((await t.req("PUT", "/admin/pricing", { token: alice.token, body: SETTINGS })).status).toBe(403);
    expect((await t.req("PUT", "/admin/pricing", { token: staff.token, body: SETTINGS })).status).toBe(403);
    expect((await t.req("GET", "/admin/pricing", { token: staff.token })).body.shippingMethods[0].id).toBe("standard");
    expect((await t.req("GET", "/admin/pricing", { token: alice.token })).status).toBe(403);
  });

  it("starts with safe defaults: no tax, no discounts, free shipping", async () => {
    const fresh = await createTestApp();
    const a = await fresh.user("admin");
    const defaults = (await fresh.req("GET", "/admin/pricing", { token: a.token })).body;
    expect(defaults).toMatchObject({ pricesIncludeTax: false, taxRules: [], promotions: [] });
    expect(defaults.shippingMethods[0]).toMatchObject({ id: "standard", regions: ["*"] });
  });

  it("is saved, and shipping options are public", async () => {
    expect((await t.req("GET", "/admin/pricing", { token: admin.token })).body).toEqual(SETTINGS);
    const methods = await t.req("GET", "/shipping-methods");
    expect(methods.body.shippingMethods).toEqual([{ id: "standard", name: "Standard", regions: ["KE"] }]);
  });

  it("rejects invalid settings without saving anything", async () => {
    const put = (change: object) => t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, ...change } });
    const promo = SETTINGS.promotions[0]!;
    expect((await put({ promotions: [{ ...promo, effect: { ...promo.effect, bps: 0 } }] })).status).toBe(400);
    expect((await put({ promotions: [{ ...promo, effect: { ...promo.effect, bps: 10001 } }] })).status).toBe(400);
    expect((await put({ promotions: [promo, { ...promo, id: "other" }] })).status).toBe(400); // duplicate code
    expect((await put({ promotions: [promo, promo] })).status).toBe(400); // duplicate id
    expect((await put({ taxRules: [{ name: "X", region: "KE", category: "standard", rateBps: 99999 }] })).status).toBe(400);
    expect((await put({ shippingMethods: [{ ...SETTINGS.shippingMethods[0]!, tiers: [{ upToGrams: 500, feeMinor: 1 }, { upToGrams: 500, feeMinor: 2 }] }] })).status).toBe(400);
    expect((await put({ surprise: true })).status).toBe(400);
    expect((await t.req("GET", "/admin/pricing", { token: admin.token })).body).toEqual(SETTINGS);
  });
});

describe("quotes (hand-computed)", () => {
  it("3 shirts at 10.00: shipping 5.00 (600 g), 16% VAT on goods and shipping = 40.60", async () => {
    const id = await cart(alice);
    const r = await quote(alice, id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      subtotal: { amount: 3000 },
      discountTotal: { amount: 0 },
      shipping: { amount: 500 },
      taxTotal: { amount: 560 }, // 480 on goods + 80 on shipping
      total: { amount: 4060 },
    });
    expect(r.body.lines[0]).toMatchObject({ gross: { amount: 3000 }, net: { amount: 3000 }, tax: { amount: 480 } });
  });

  it("a 10% coupon: 3000 - 300 = 2700, tax 432 + 80, shipping 500 = 37.12", async () => {
    const id = await cart(alice);
    const r = await quote(alice, id, { couponCodes: ["save10"] });
    expect(r.body).toMatchObject({ discountTotal: { amount: 300 }, taxTotal: { amount: 512 }, total: { amount: 3712 } });
    expect(r.body.appliedPromotions).toEqual([{ id: "save10", name: "Save 10%", discount: { amount: 300, currency: "USD" } }]);
  });

  it("reduced-rate items use their own tax rate: 2 x 25.00 at 8% + 500 shipping = 59.80", async () => {
    const id = await cart(alice, "TEE-BLUE", 2); // 600 g, so shipping is 500
    expect((await quote(alice, id)).body).toMatchObject({ subtotal: { amount: 5000 }, shipping: { amount: 500 }, taxTotal: { amount: 480 }, total: { amount: 5980 } });
  });

  it("shipping follows weight tiers and is free over the threshold", async () => {
    const heavy = await cart(alice, "TEE-RED", 6); // 1200 g
    expect((await quote(alice, heavy)).body.shipping.amount).toBe(900);
    const big = await cart(bob, "TEE-BLUE", 5); // 12500, over 10000
    expect((await quote(bob, big)).body.shipping.amount).toBe(0);
  });

  it("with tax-inclusive prices, tax is carved out and the total is just goods + shipping", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, pricesIncludeTax: true } });
    const id = await cart(alice);
    const r = await quote(alice, id);
    expect(r.body.taxInclusive).toBe(true);
    expect(r.body).toMatchObject({ taxTotal: { amount: 414 + 69 }, total: { amount: 3500 } });
  });

  it("reports coupons it could not use, with the reason", async () => {
    const id = await cart(alice);
    const r = await quote(alice, id, { couponCodes: ["NOPE", "SAVE10"] });
    expect(r.body.rejectedCodes).toEqual([{ code: "NOPE", reason: "unknown_code" }]);
    expect(r.body.total.amount).toBe(3712);
  });

  it("respects a coupon's date window using the app clock", async () => {
    const startsAt = new Date(t.clock.now().getTime() + 1_000_000).toISOString();
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, promotions: [{ ...SETTINGS.promotions[0]!, startsAt }] } });
    const id = await cart(alice);
    expect((await quote(alice, id, { couponCodes: ["SAVE10"] })).body.rejectedCodes).toEqual([{ code: "SAVE10", reason: "not_started" }]);
    t.clock.advance(1_500_000);
    const later = await t.user("customer"); // the earlier tokens have expired by now
    const id2 = await cart(later);
    expect((await quote(later, id2, { couponCodes: ["SAVE10"] })).body.discountTotal.amount).toBe(300);
  });

  it("is only a preview: nothing is reserved or claimed", async () => {
    const id = await cart(alice);
    await quote(alice, id, { couponCodes: ["ONCE"] });
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body.reserved).toBe(0);
    const bobCart = await cart(bob);
    expect((await quote(bob, bobCart, { couponCodes: ["ONCE"] })).body.discountTotal.amount).toBe(100);
  });

  it("validates the choices, and only works on a cart", async () => {
    const id = await cart(alice);
    expect((await quote(alice, id, { shippingMethodId: "teleport" })).status).toBe(422);
    expect((await quote(alice, id, { region: "US" })).status).toBe(422);
    expect((await t.req("POST", `/orders/${id}/quote`, { token: alice.token, body: { region: "KE" } })).status).toBe(400);
    expect((await quote(alice, id, { couponCodes: ["A", "B", "C", "D", "E", "F"] })).status).toBe(400);
    expect((await quote(alice, id, { price: 1 })).status).toBe(400);
    await checkout(alice, id);
    expect((await quote(alice, id)).status).toBe(409);
  });

  it("one customer cannot price another's order", async () => {
    const id = await cart(alice);
    expect((await quote(bob, id)).status).toBe(404);
  });
});

describe("checkout fixes the price and payment charges it", () => {
  it("stores the quote, and the provider is charged exactly the quoted total", async () => {
    const id = await cart(alice);
    const co = await checkout(alice, id, { couponCodes: ["SAVE10"] });
    expect(co.body.state).toBe("reserved");
    expect(co.body.quote.total).toEqual({ amount: 3712, currency: "USD" });
    expect(co.body.payable.amount).toBe(3712);
    const paid = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect(paid.body.paidAmount.amount).toBe(3712);
    expect(t.services.payments.approved[0]?.amount.amount).toBe(3712);
  });

  it("later price or rule changes do not touch an order already checked out", async () => {
    const id = await cart(alice);
    await checkout(alice, id);
    t.clock.advance(60_000);
    await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: 9999 } });
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, taxRules: [] } });
    const paid = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect(paid.body.paidAmount.amount).toBe(4060);
  });

  it("refuses an item that was deactivated after it went into the cart", async () => {
    const id = await cart(alice);
    const prod = (await t.req("GET", "/products")).body.products[0].id;
    await t.req("PATCH", `/products/${prod}`, { token: staff.token, body: { active: false } });
    const r = await checkout(alice, id);
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("ITEM_UNAVAILABLE");
  });

  it("replaying the same checkout returns the same order; a different key on a reserved order is refused", async () => {
    const id = await cart(alice);
    const k = key("co");
    const first = await checkout(alice, id, { couponCodes: ["ONCE"] }, k);
    const replay = await checkout(alice, id, { couponCodes: ["ONCE"] }, k);
    expect(replay.body).toEqual(first.body);
    const other = await checkout(alice, id, { couponCodes: ["ONCE"] });
    expect(other).toMatchObject({ status: 409 });
    expect(other.body.error.code).toBe("INVALID_TRANSITION");
    // ...and the refused attempt did not give back the coupon use that alice's order legitimately holds:
    const b = await cart(bob);
    expect((await checkout(bob, b, { couponCodes: ["ONCE"] })).body.quote.discountTotal.amount).toBe(0);
  });
});

describe("coupon limits", () => {
  it("a one-use coupon goes to the first order that checks out; later buyers see it as used up", async () => {
    const a = await cart(alice);
    const b = await cart(bob);
    expect((await checkout(alice, a, { couponCodes: ["ONCE"] })).body.quote.discountTotal.amount).toBe(100);
    const preview = await quote(bob, b, { couponCodes: ["ONCE"] });
    expect(preview.body.rejectedCodes).toEqual([{ code: "ONCE", reason: "usage_exhausted" }]);
    const co = await checkout(bob, b, { couponCodes: ["ONCE"] });
    expect(co.status).toBe(200); // bob still checks out, just at full price
    expect(co.body.quote.discountTotal.amount).toBe(0);
  });

  it("two buyers checking out at once: exactly one gets the discount, whatever the timing", async () => {
    const a = await cart(alice);
    const b = await cart(bob);
    const results = await Promise.all([checkout(alice, a, { couponCodes: ["ONCE"] }), checkout(bob, b, { couponCodes: ["ONCE"] })]);
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(results.filter((r) => r.status === 200 && r.body.quote.discountTotal.amount === 100)).toHaveLength(1);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("COUPON_UNAVAILABLE");
  });

  it("when both are priced before either claims, the loser gets a clear 409 and keeps a usable cart", async () => {
    // Slow the claim step so both buyers see the coupon as still available, then race to claim it.
    const usage = t.services.usage as unknown as { claim: (...args: unknown[]) => Promise<boolean> };
    const realClaim = usage.claim.bind(usage);
    usage.claim = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return realClaim(...args);
    };
    const a = await cart(alice);
    const b = await cart(bob);
    const [ra, rb] = await Promise.all([checkout(alice, a, { couponCodes: ["ONCE"] }), checkout(bob, b, { couponCodes: ["ONCE"] })]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    const [loser, loserCart, loserUser] = ra.status === 409 ? [ra, a, alice] : [rb, b, bob];
    expect(loser.body.error.code).toBe("COUPON_UNAVAILABLE");
    usage.claim = realClaim; // the race is over
    expect((await t.req("GET", `/orders/${loserCart}`, { token: loserUser.token })).body.state).toBe("cart");
    const retry = await checkout(loserUser, loserCart, { couponCodes: ["ONCE"] });
    expect(retry.status).toBe(200);
    expect(retry.body.quote.discountTotal.amount).toBe(0); // the use is taken, so it is quoted at full price now
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body.reserved).toBe(6); // both orders reserved 3
  });

  it("two checkouts of the same cart at once: one wins, and the loser's failure does not release the winner's coupon use", async () => {
    // Slow the claim so both requests pass the "is still a cart" check before either reserves stock.
    const usage = t.services.usage as unknown as { claim: (...args: unknown[]) => Promise<boolean> };
    const realClaim = usage.claim.bind(usage);
    usage.claim = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return realClaim(...args);
    };
    const a = await cart(alice);
    const [r1, r2] = await Promise.all([checkout(alice, a, { couponCodes: ["ONCE"] }), checkout(alice, a, { couponCodes: ["ONCE"] })]);
    usage.claim = realClaim;
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect((await t.req("GET", `/orders/${a}`, { token: alice.token })).body.state).toBe("reserved");
    // The winner still holds the one-use coupon, so Bob cannot have it.
    const b = await cart(bob);
    expect((await checkout(bob, b, { couponCodes: ["ONCE"] })).body.quote.discountTotal.amount).toBe(0);
  });

  it("cancelling an order gives its coupon use back", async () => {
    const a = await cart(alice);
    await checkout(alice, a, { couponCodes: ["ONCE"] });
    await t.req("POST", `/orders/${a}/cancel`, { token: alice.token, key: key("x") });
    const b = await cart(bob);
    expect((await checkout(bob, b, { couponCodes: ["ONCE"] })).body.quote.discountTotal.amount).toBe(100);
  });

  it("a checkout that fails on stock does not keep the coupon use", async () => {
    const a = await cart(alice, "TEE-RED", 11); // only 10 in stock
    const failed = await checkout(alice, a, { couponCodes: ["ONCE"] });
    expect(failed).toMatchObject({ status: 409 });
    expect(failed.body.error.code).toBe("INSUFFICIENT_STOCK");
    const b = await cart(bob);
    expect((await checkout(bob, b, { couponCodes: ["ONCE"] })).body.quote.discountTotal.amount).toBe(100);
  });

  it("a per-customer limit applies to one person across their orders", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, promotions: [{ ...SETTINGS.promotions[0]!, maxUsesPerCustomer: 1 }] } });
    const a1 = await cart(alice);
    const a2 = await cart(alice);
    expect((await checkout(alice, a1, { couponCodes: ["SAVE10"] })).body.quote.discountTotal.amount).toBe(300);
    expect((await checkout(alice, a2, { couponCodes: ["SAVE10"] })).body.quote.discountTotal.amount).toBe(0);
    const b = await cart(bob);
    expect((await checkout(bob, b, { couponCodes: ["SAVE10"] })).body.quote.discountTotal.amount).toBe(300);
  });
});
