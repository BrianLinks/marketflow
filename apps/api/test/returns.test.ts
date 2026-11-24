import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

const SETTINGS = {
  pricesIncludeTax: false,
  shippingTaxCategory: "standard",
  taxRules: [
    { name: "VAT", region: "KE", category: "standard", rateBps: 1600 },
    { name: "VAT reduced", region: "KE", category: "reduced", rateBps: 800 },
  ],
  shippingMethods: [{ id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 1000, feeMinor: 500 }, { upToGrams: 5000, feeMinor: 900 }] }],
  promotions: [],
};
const CHOICES = { region: "KE", shippingMethodId: "standard" };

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
  await t.req("PUT", "/admin/pricing", { token: admin.token, body: SETTINGS });
});

const post = (who: { token: string }, url: string, body?: object, k = key("k")) => t.req("POST", url, { token: who.token, key: k, ...(body ? { body } : {}) });
const placed = async (who = alice, sku = "TEE-RED", qty = 3) => {
  const id = (await post(who, "/orders")).body.id as string;
  await post(who, `/orders/${id}/items`, { sku, qty });
  await post(who, `/orders/${id}/checkout`, CHOICES);
  return id;
};
const paid = async (who = alice, sku = "TEE-RED", qty = 3) => {
  const id = await placed(who, sku, qty);
  await post(who, `/orders/${id}/pay`);
  return id;
};
const shipped = async (who = alice, sku = "TEE-RED", qty = 3) => {
  const id = await paid(who, sku, qty);
  await post(staff, `/orders/${id}/fulfill`);
  return id;
};
const ret = (id: string, items: object[], who = staff, k = key("ret")) => post(who, `/orders/${id}/returns`, { items }, k);
const resell = (sku: string, qty: number) => ({ sku, qty, condition: "resellable" });
const books = async () => (await t.req("GET", "/admin/reconciliation", { token: staff.token })).body;
const stock = async (sku = "TEE-RED") => (await t.req("GET", `/inventory/${sku}`, { token: staff.token })).body;

describe("payment books the sale", () => {
  it("a paid order appears in the books and matches the provider's record exactly", async () => {
    const id = await paid();
    const r = await books();
    expect(r).toMatchObject({ balanced: true, matched: 1, cashInJournal: 4060, cashAtProvider: 4060, problems: [] });
    expect(r.accounts).toEqual({ cash: 4060, revenue: -3000, shipping_revenue: -500, tax_payable: -560 });
    expect(r.orders).toEqual([{ orderId: id, captured: 4060, refunded: 0, kept: 4060 }]);
  });

  it("an unpaid order leaves the books empty", async () => {
    await placed();
    expect(await books()).toMatchObject({ balanced: true, matched: 0, cashInJournal: 0 });
  });

  it("if the books are down when a customer pays, the order stays unpaid, reconciliation shows the gap, and a retry heals it without charging twice", async () => {
    const id = await placed();
    const returns = t.services.returns as unknown as { recordSale: (...args: unknown[]) => Promise<void> };
    const real = returns.recordSale.bind(returns);
    let down = true;
    returns.recordSale = async (...args) => {
      if (down) throw new Error("books offline");
      return real(...args);
    };
    const k = key("pay");
    expect((await post(alice, `/orders/${id}/pay`, undefined, k)).status).toBe(500);
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.state).toBe("reserved");
    const gap = await books();
    expect(gap.balanced).toBe(false);
    expect(gap.missingInJournal).toEqual([`sale:${id}`]); // the provider has the money, the books do not yet
    down = false;
    const retry = await post(alice, `/orders/${id}/pay`, undefined, k);
    expect(retry.body.state).toBe("paid");
    expect(t.services.payments.approved).toHaveLength(1); // charged once
    expect(await books()).toMatchObject({ balanced: true, matched: 1 });
  });
});

describe("returns (hand-computed)", () => {
  it("returning 1 of 3 shirts refunds 11.60 (10.00 + 1.60 tax), restocks it, and keeps shipping", async () => {
    const id = await shipped();
    const r = await ret(id, [resell("TEE-RED", 1)]);
    expect(r.status).toBe(201);
    expect(r.body.return).toMatchObject({ goodsTotal: { amount: 1000 }, taxTotal: { amount: 160 }, netRefund: { amount: 1160 }, shipping: null });
    expect((await stock()).onHand).toBe(8); // 10 - 3 sold + 1 back
    const s = (await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body;
    expect(s).toMatchObject({ captured: { amount: 4060 }, refunded: { amount: 1160 }, kept: { amount: 2900 }, purchasedUnits: 3, returnedUnits: 1 });
    expect(await books()).toMatchObject({ balanced: true, cashInJournal: 2900 });
  });

  it("returning everything in pieces refunds exactly 40.60, shipping with the last unit, and the order becomes returned", async () => {
    const id = await shipped();
    await ret(id, [resell("TEE-RED", 1)]);
    const last = await ret(id, [resell("TEE-RED", 2)]);
    expect(last.body.return.shipping).toMatchObject({ goods: { amount: 500 }, tax: { amount: 80 }, total: { amount: 580 } });
    expect(last.body.order.state).toBe("returned");
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body).toMatchObject({ refunded: { amount: 4060 }, kept: { amount: 0 } });
    const r = await books();
    expect(r.balanced).toBe(true);
    expect(r.accounts.cash).toBe(0);
    expect(r.accounts.tax_payable).toBe(0); // every cent of tax collected has been returned
    expect((await stock()).onHand).toBe(10);
  });

  it("damaged goods are refunded but not put back on the shelf", async () => {
    const id = await shipped();
    await ret(id, [{ sku: "TEE-RED", qty: 1, condition: "damaged" }]);
    expect((await stock()).onHand).toBe(7);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body.refunded.amount).toBe(1160);
  });

  it("applies the saved return policy: a 10% restocking fee is kept on the goods only", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, returns: { windowDays: 30, restockingFeeBps: 1000, refundShippingOnFullReturn: true } } });
    const id = await shipped();
    const r = await ret(id, [resell("TEE-RED", 1)]);
    expect(r.body.return).toMatchObject({ gross: { amount: 1160 }, restockingFee: { amount: 100 }, netRefund: { amount: 1060 } });
    const summary = (await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body;
    expect(summary).toMatchObject({ refunded: { amount: 1060 }, fees: { amount: 100 } });
    expect((await books()).accounts.restocking_fees).toBe(-100);
  });

  it("honours the return window from the settings, using the app clock", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, returns: { windowDays: 1, restockingFeeBps: 0, refundShippingOnFullReturn: true } } });
    const id = await shipped();
    t.clock.advance(2 * 24 * 3600 * 1000);
    const later = await t.user("staff"); // earlier tokens expire after an hour
    const r = await ret(id, [resell("TEE-RED", 1)], later);
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("WINDOW_CLOSED");
  });

  it("cannot return before shipping, more than was bought, or something not in the order", async () => {
    const early = await paid();
    expect((await ret(early, [resell("TEE-RED", 1)])).body.error.code).toBe("NOT_FULFILLED");
    const id = await shipped(bob);
    expect((await ret(id, [resell("TEE-RED", 4)])).body.error.code).toBe("OVER_RETURN");
    expect((await ret(id, [resell("TEE-BLUE", 1)])).status).toBe(400);
  });

  it("validates the request", async () => {
    const id = await shipped();
    for (const bad of [[], [resell("TEE-RED", 0)], [{ sku: "TEE-RED", qty: 1, condition: "broken" }], [{ ...resell("TEE-RED", 1), refund: 99999 }]]) {
      expect((await ret(id, bad)).status).toBe(400);
    }
    expect((await post(staff, `/orders/${id}/returns`, { items: [resell("TEE-RED", 1)], amount: 5 })).status).toBe(400);
  });

  it("only staff can process returns", async () => {
    const id = await shipped();
    expect((await ret(id, [resell("TEE-RED", 1)], alice)).status).toBe(403);
    expect((await t.req("POST", `/orders/${id}/returns`, { key: key("r"), body: { items: [resell("TEE-RED", 1)] } })).status).toBe(401);
  });

  it("repeating a return request refunds and restocks once; reusing its key for something else is refused", async () => {
    const id = await shipped();
    const k = key("ret");
    const first = await ret(id, [resell("TEE-RED", 1)], staff, k);
    const again = await ret(id, [resell("TEE-RED", 1)], staff, k);
    expect(again.body.return).toEqual(first.body.return);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body.refunded.amount).toBe(1160);
    expect((await stock()).onHand).toBe(8);
    expect((await ret(id, [resell("TEE-RED", 2)], staff, k)).body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("five staff racing to return the last unit: exactly one refund", async () => {
    const id = await shipped(alice, "TEE-BLUE", 1); // 25.00 + 2.00 tax + 5.00 shipping + 0.80 tax = 32.80
    const results = await Promise.all(Array.from({ length: 5 }, () => ret(id, [resell("TEE-BLUE", 1)])));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === "OVER_RETURN")).toBe(true);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body.refunded.amount).toBe(3280);
    expect((await books()).balanced).toBe(true);
  });
});

describe("cancelling a paid order refunds it", () => {
  it("refunds everything including shipping, releases the stock, and the books close at zero", async () => {
    const id = await paid();
    const c = await post(alice, `/orders/${id}/cancel`);
    expect(c.body).toMatchObject({ state: "cancelled", refundDue: { amount: 4060 } });
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body).toMatchObject({ refunded: { amount: 4060 }, kept: { amount: 0 }, cancelled: true });
    expect((await stock()).available).toBe(10);
    const r = await books();
    expect(r.balanced).toBe(true);
    expect(r.accounts.cash).toBe(0);
  });

  it("cancelling an unpaid order creates no refund and no books", async () => {
    const id = await placed();
    expect((await post(alice, `/orders/${id}/cancel`)).body.state).toBe("cancelled");
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body).toMatchObject({ captured: { amount: 0 }, refunded: { amount: 0 }, returns: [] });
    expect(await books()).toMatchObject({ balanced: true, matched: 0 });
  });

  it("repeating the cancel changes nothing", async () => {
    const id = await paid();
    const k = key("x");
    await post(alice, `/orders/${id}/cancel`, undefined, k);
    await post(alice, `/orders/${id}/cancel`, undefined, k);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).body.refunded.amount).toBe(4060);
  });
});

describe("who can see what", () => {
  it("a customer sees refunds on their own orders only", async () => {
    const id = await shipped();
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: alice.token })).status).toBe(200);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: bob.token })).status).toBe(404);
    expect((await t.req("GET", `/orders/${id}/refunds`, { token: staff.token })).status).toBe(200);
    expect((await t.req("GET", `/orders/${id}/refunds`)).status).toBe(401);
  });

  it("only staff see the reconciliation report", async () => {
    expect((await t.req("GET", "/admin/reconciliation", { token: alice.token })).status).toBe(403);
    expect((await t.req("GET", "/admin/reconciliation")).status).toBe(401);
    expect((await t.req("GET", "/admin/reconciliation", { token: admin.token })).status).toBe(200);
  });

  it("the return policy is validated when saved", async () => {
    const put = (returns: object) => t.req("PUT", "/admin/pricing", { token: admin.token, body: { ...SETTINGS, returns } });
    expect((await put({ windowDays: 400, restockingFeeBps: 0, refundShippingOnFullReturn: true })).status).toBe(400);
    expect((await put({ windowDays: 30, restockingFeeBps: 20000, refundShippingOnFullReturn: true })).status).toBe(400);
    expect((await put({ windowDays: 30, restockingFeeBps: 0 })).status).toBe(400);
    expect((await put({ windowDays: 30, restockingFeeBps: 0, refundShippingOnFullReturn: false })).status).toBe(200);
  });
});
