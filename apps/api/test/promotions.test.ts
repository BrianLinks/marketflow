import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

const BASE = {
  pricesIncludeTax: false,
  shippingTaxCategory: "standard",
  taxRules: [{ name: "VAT", region: "KE", category: "standard", rateBps: 1600 }],
  shippingMethods: [{ id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 5000, feeMinor: 500 }] }],
  promotions: [{ id: "save10", name: "Save 10%", code: "SAVE10", priority: 0, effect: { type: "percent", bps: 1000, target: { kind: "all" } } }],
};
const FLASH = { name: "Flash 20%", code: "FLASH20", priority: 5, effect: { type: "percent", bps: 2000, target: { kind: "all" } } };
const CHECKOUT = { region: "KE", shippingMethodId: "standard" };

let t: TestApp;
let admin: { token: string };
let staff: { token: string };
let alice: { id: string; token: string };

beforeEach(async () => {
  t = await createTestApp();
  admin = await t.user("admin");
  staff = await t.user("staff");
  alice = await t.user("customer", "alice");
  await seedCatalog(t, staff.token, 20);
  expect((await t.req("PUT", "/admin/pricing", { token: admin.token, body: BASE })).status).toBe(200);
});

const create = (body: object = FLASH, k = key("promo"), who: { token: string } = admin) => t.req("POST", "/admin/promotions", { token: who.token, key: k, body });
const list = async () => (await t.req("GET", "/admin/promotions", { token: staff.token })).body.promotions as any[];
const find = async (id: string) => (await list()).find((p) => p.id === id);
const cart = async (qty = 3) => {
  const id = (await t.req("POST", "/orders", { token: alice.token, key: key("cart") })).body.id as string;
  await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("add"), body: { sku: "TEE-RED", qty } });
  return id;
};
const quote = (id: string, codes: string[]) => t.req("POST", `/orders/${id}/quote`, { token: alice.token, body: { ...CHECKOUT, couponCodes: codes } });
const checkout = (id: string, codes: string[]) => t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { ...CHECKOUT, couponCodes: codes } });

describe("who may do what", () => {
  it("staff can look; only admins change; customers and visitors cannot do either", async () => {
    expect((await t.req("GET", "/admin/promotions")).status).toBe(401);
    expect((await t.req("GET", "/admin/promotions", { token: alice.token })).status).toBe(403);
    expect((await t.req("GET", "/admin/promotions", { token: staff.token })).status).toBe(200);
    expect((await create(FLASH, key("p"), staff)).status).toBe(403);
    expect((await create(FLASH, key("p"), alice)).status).toBe(403);
    expect((await t.req("POST", "/admin/promotions", { key: key("p"), body: FLASH })).status).toBe(401); // no sign-in at all
    const p = (await create()).body;
    for (const [method, path, body] of [["PUT", `/admin/promotions/${p.id}`, FLASH], ["POST", `/admin/promotions/${p.id}/pause`, undefined], ["POST", `/admin/promotions/${p.id}/resume`, undefined], ["DELETE", `/admin/promotions/${p.id}`, undefined]] as const) {
      expect((await t.req(method, path, { token: staff.token, body })).status, `staff ${method} ${path}`).toBe(403);
      expect((await t.req(method, path, { body })).status, `anon ${method} ${path}`).toBe(401);
    }
  });
});

describe("creating", () => {
  it("adds a promotion that customers can use straight away", async () => {
    const id = await cart();
    expect((await quote(id, ["FLASH20"])).body.rejectedCodes).toHaveLength(1); // not offered yet
    const r = await create();
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "Flash 20%", code: "FLASH20", enabled: true, status: "live", liveUses: 0, orders: 0, discountGiven: { amount: 0 } });
    const q = (await quote(id, ["FLASH20"])).body;
    expect(q.rejectedCodes).toEqual([]);
    expect(q.discountTotal.amount).toBe(600); // 20% of 3 x 10.00
    expect(q.appliedPromotions[0]).toMatchObject({ id: r.body.id, name: "Flash 20%" });
  });

  it("repeating the request returns the same promotion; the same key for a different one is refused", async () => {
    const k = key("promo");
    const a = await create(FLASH, k);
    const b = await create({ priority: 5, effect: { target: { kind: "all" }, bps: 2000, type: "percent" }, code: "FLASH20", name: "Flash 20%" }, k); // same content, keys in another order
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.id).toBe(a.body.id);
    expect((await list()).filter((p) => p.code === "FLASH20")).toHaveLength(1);
    expect((await create({ ...FLASH, name: "Something else" }, k)).body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("refuses what the pricing engine would refuse, and changes nothing", async () => {
    const before = JSON.stringify(await list());
    const bad: Array<[string, object]> = [
      ["a code already in use, whatever its case", { ...FLASH, code: "save10" }],
      ["a percentage of zero", { ...FLASH, effect: { type: "percent", bps: 0, target: { kind: "all" } } }],
      ["more than 100 percent", { ...FLASH, effect: { type: "percent", bps: 10001, target: { kind: "all" } } }],
      ["an end before the start", { ...FLASH, startsAt: "2026-07-02T00:00:00.000Z", endsAt: "2026-07-01T00:00:00.000Z" }],
      ["a fixed amount of nothing", { ...FLASH, effect: { type: "fixed", amountMinor: 0, target: { kind: "all" } } }],
      ["a free-gift offer with nothing to buy", { ...FLASH, effect: { type: "bogo", buyQty: 0, getQty: 1, getBps: 10000, target: { kind: "all" } } }],
    ];
    for (const [why, body] of bad) {
      const r = await create(body);
      expect(r.status, why).toBe(400);
    }
    expect(JSON.stringify(await list())).toBe(before);
  });

  it("validates the shape: no id, no unknown fields, a real name, a key", async () => {
    for (const body of [{ ...FLASH, id: "mine" }, { ...FLASH, surprise: 1 }, { ...FLASH, name: "  " }, { ...FLASH, priority: 5000 }, { ...FLASH, startsAt: "tomorrow" }, { ...FLASH, maxUses: 0 }, { name: "x" }]) {
      expect((await create(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await t.req("POST", "/admin/promotions", { token: admin.token, body: FLASH })).status).toBe(400); // no Idempotency-Key
  });

  it("leaves every other pricing setting exactly as it was", async () => {
    await create();
    const after = (await t.req("GET", "/admin/pricing", { token: admin.token })).body;
    expect({ ...after, promotions: undefined }).toEqual({ ...BASE, promotions: undefined });
    expect(after.promotions.map((p: any) => p.id)).toEqual(["save10", expect.stringMatching(/^promo_/)]);
  });

  it("two admins creating at the same moment never lose one another's work, even on a slow store", async () => {
    // A store that takes a moment to answer is when an unprotected read-then-save loses updates: everyone reads the
    // same starting point, and the last to save wins. The edits must queue up instead.
    const realGet = t.services.settings.get.bind(t.services.settings);
    t.services.settings.get = async () => {
      const value = await realGet();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return value;
    };
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => create({ ...FLASH, name: `Promo ${i}`, code: `CODE${i}` })));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const codes = (await list()).map((p) => p.code).sort();
    expect(codes).toEqual(["CODE0", "CODE1", "CODE2", "CODE3", "CODE4", "CODE5", "CODE6", "CODE7", "CODE8", "CODE9", "SAVE10"]);
  });
});

describe("editing, pausing and deleting", () => {
  it("replaces a promotion's terms but keeps its id and history", async () => {
    const p = (await create()).body;
    const r = await t.req("PUT", `/admin/promotions/${p.id}`, { token: admin.token, body: { ...FLASH, name: "Flash 25%", effect: { type: "percent", bps: 2500, target: { kind: "all" } } } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: p.id, name: "Flash 25%" });
    expect((await quote(await cart(), ["FLASH20"])).body.discountTotal.amount).toBe(750);
    expect((await t.req("PUT", "/admin/promotions/nope", { token: admin.token, body: FLASH })).status).toBe(404);
    expect((await t.req("PUT", `/admin/promotions/${p.id}`, { token: admin.token, body: { ...FLASH, code: "SAVE10" } })).status).toBe(400); // collides with another code
    expect((await find(p.id)).name).toBe("Flash 25%"); // the refused edit changed nothing
  });

  it("editing a paused promotion keeps it paused (fixing a typo must not put it live)", async () => {
    const p = (await create()).body;
    await t.req("POST", `/admin/promotions/${p.id}/pause`, { token: admin.token });
    const edited = await t.req("PUT", `/admin/promotions/${p.id}`, { token: admin.token, body: { ...FLASH, name: "Flash, corrected" } }); // the form never sends the on/off flag
    expect(edited.body).toMatchObject({ name: "Flash, corrected", enabled: false, status: "paused" });
    expect((await quote(await cart(), ["FLASH20"])).body.rejectedCodes).toHaveLength(1); // customers still cannot use it
    // and an edit that does say so is obeyed
    expect((await t.req("PUT", `/admin/promotions/${p.id}`, { token: admin.token, body: { ...FLASH, enabled: true } })).body).toMatchObject({ enabled: true, status: "live" });
    expect((await t.req("PUT", `/admin/promotions/${p.id}`, { token: admin.token, body: { ...FLASH, enabled: false } })).body).toMatchObject({ enabled: false });
  });

  it("pausing hides it from checkout; resuming brings it back; repeating either is harmless", async () => {
    const p = (await create()).body;
    const id = await cart();
    for (let i = 0; i < 2; i++) expect((await t.req("POST", `/admin/promotions/${p.id}/pause`, { token: admin.token })).body).toMatchObject({ enabled: false, status: "paused" });
    expect((await quote(id, ["FLASH20"])).body.rejectedCodes).toHaveLength(1);
    expect((await quote(id, ["SAVE10"])).body.discountTotal.amount).toBe(300); // other promotions are unaffected
    for (let i = 0; i < 2; i++) expect((await t.req("POST", `/admin/promotions/${p.id}/resume`, { token: admin.token })).body).toMatchObject({ enabled: true, status: "live" });
    expect((await quote(id, ["FLASH20"])).body.discountTotal.amount).toBe(600);
    expect((await t.req("POST", "/admin/promotions/nope/pause", { token: admin.token })).status).toBe(404);
  });

  it("a paused promotion is still checked: a paused duplicate code is refused too", async () => {
    await create({ ...FLASH, enabled: false });
    expect((await create({ ...FLASH, name: "Other" })).status).toBe(400); // same code as the paused one
  });

  it("a pause and a delete and a create at the same moment all take effect, even on a slow store", async () => {
    const a = (await create({ ...FLASH, code: "AAA" })).body;
    const b = (await create({ ...FLASH, code: "BBB" })).body;
    const realGet = t.services.settings.get.bind(t.services.settings);
    t.services.settings.get = async () => {
      const value = await realGet();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return value;
    };
    await Promise.all([
      t.req("POST", `/admin/promotions/${a.id}/pause`, { token: admin.token }),
      t.req("DELETE", `/admin/promotions/${b.id}`, { token: admin.token }),
      create({ ...FLASH, code: "CCC" }),
    ]);
    const after = await list();
    expect(after.find((p) => p.id === a.id)).toMatchObject({ enabled: false });
    expect(after.find((p) => p.id === b.id)).toBeUndefined();
    expect(after.some((p) => p.code === "CCC")).toBe(true);
  });

  it("deletes one that was never used, and only that", async () => {
    const p = (await create()).body;
    expect((await t.req("DELETE", `/admin/promotions/${p.id}`, { token: admin.token })).body).toEqual({ deleted: true, id: p.id });
    expect(await find(p.id)).toBeUndefined();
    expect((await t.req("DELETE", `/admin/promotions/${p.id}`, { token: admin.token })).status).toBe(404);
  });

  it("refuses to delete one that an order holds or paid with, and says to pause it instead", async () => {
    const p = (await create()).body;
    const id = await cart();
    await checkout(id, ["FLASH20"]); // a live order now holds a use
    const r = await t.req("DELETE", `/admin/promotions/${p.id}`, { token: admin.token });
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("PROMOTION_IN_USE");
    expect(await find(p.id)).toBeDefined();
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect((await t.req("DELETE", `/admin/promotions/${p.id}`, { token: admin.token })).status).toBe(409); // paid with it
    await t.req("POST", `/admin/promotions/${p.id}/pause`, { token: admin.token });
    expect((await find(p.id)).status).toBe("paused");
  });

  it("can delete one again once the only order that held it was cancelled", async () => {
    const p = (await create()).body;
    const id = await cart();
    await checkout(id, ["FLASH20"]);
    await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("cx") });
    expect((await t.req("DELETE", `/admin/promotions/${p.id}`, { token: admin.token })).status).toBe(200);
  });
});

describe("what the page shows", () => {
  it("counts live uses, and the orders and discount of promotions that paid", async () => {
    const p = (await create()).body;
    const id = await cart();
    const q = (await checkout(id, ["FLASH20"])).body;
    expect(await find(p.id)).toMatchObject({ liveUses: 1, orders: 0 }); // held, not yet paid
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect(await find(p.id)).toMatchObject({ liveUses: 1, orders: 1, discountGiven: { amount: q.quote.discountTotal.amount, currency: "USD" } });
    expect((await find("save10"))).toMatchObject({ liveUses: 0, orders: 0 });
  });

  it("cancelling a paid order takes it out of the totals", async () => {
    const p = (await create()).body;
    const id = await cart();
    await checkout(id, ["FLASH20"]);
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("cx") });
    expect(await find(p.id)).toMatchObject({ liveUses: 0, orders: 0, discountGiven: { amount: 0 } });
  });

  it("works out each promotion's status from its dates, its limits and whether it is paused", async () => {
    const day = 24 * 3600 * 1000;
    const scheduled = (await create({ ...FLASH, code: "LATER", startsAt: "2026-06-10T00:00:00.000Z", endsAt: "2026-06-20T00:00:00.000Z" })).body;
    const once = (await create({ ...FLASH, code: "ONCE", maxUses: 1 })).body;
    const paused = (await create({ ...FLASH, code: "OFF", enabled: false })).body;
    expect([scheduled.status, once.status, paused.status]).toEqual(["scheduled", "live", "paused"]);

    const id = await cart();
    await checkout(id, ["ONCE"]);
    expect((await find(once.id)).status).toBe("used_up");
    await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("cx") });
    expect((await find(once.id)).status).toBe("live"); // the use was given back

    t.clock.advance(10 * day); // 11 June: the window is open
    const later = await t.user("staff", "later");
    const view = async () => (await t.req("GET", "/admin/promotions", { token: later.token })).body.promotions.find((p: any) => p.id === scheduled.id);
    expect((await view()).status).toBe("live");
    t.clock.advance(10 * day); // 21 June: ended
    const evenLater = await t.user("staff", "evenlater");
    expect((await t.req("GET", "/admin/promotions", { token: evenLater.token })).body.promotions.find((p: any) => p.id === scheduled.id).status).toBe("ended");
  });

  it("lists the promotions that were already configured, with their stats", async () => {
    expect(await list()).toEqual([expect.objectContaining({ id: "save10", code: "SAVE10", enabled: true, status: "live", liveUses: 0, orders: 0 })]);
  });

  it("starts empty on a shop that has never saved any pricing rules", async () => {
    const fresh = await createTestApp();
    const a = await fresh.user("admin");
    expect((await fresh.req("GET", "/admin/promotions", { token: a.token })).body.promotions).toEqual([]);
    expect((await fresh.req("POST", "/admin/promotions", { token: a.token, key: key("p"), body: FLASH })).status).toBe(201);
  });
});
