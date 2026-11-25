import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SETTINGS = { pricesIncludeTax: false, shippingTaxCategory: "standard", taxRules: [], shippingMethods: [{ id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 5000, feeMinor: 500 }] }], promotions: [] };

let t: TestApp;
let admin: { id: string; token: string };
let staff: { id: string; token: string };
let alice: { id: string; token: string };

beforeEach(async () => {
  t = await createTestApp();
  admin = await t.user("admin");
  staff = await t.user("staff");
  alice = await t.user("customer", "alice");
  await t.req("PUT", "/admin/pricing", { token: admin.token, body: SETTINGS });
});

const get = async (who: { token: string } = staff) => (await t.req("GET", "/admin/notifications", { token: who.token })).body;
const keysOf = async (who: { token: string } = staff) => ((await get(who)).items as any[]).map((n) => n.key);
/** Everyone's sign-in lasts an hour, so after time passes they sign in again. */
async function later(ms: number) {
  t.clock.advance(ms);
  admin = await t.user("admin", `admin${t.clock.now().getTime()}`);
  staff = await t.user("staff", `staff${t.clock.now().getTime()}`);
}
async function paidOrder() {
  const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
  await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 1 } });
  await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard" } });
  await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
  return id;
}

describe("who may look", () => {
  it("staff and admins; nobody else, for any of the three endpoints", async () => {
    for (const [method, path, body] of [["GET", "/admin/notifications", undefined], ["POST", "/admin/notifications/dismiss", { keys: ["stock:X:out"] }], ["POST", "/admin/notifications/restore", undefined]] as const) {
      expect((await t.req(method, path, { body })).status, `anon ${path}`).toBe(401);
      expect((await t.req(method, path, { token: alice.token, body })).status, `customer ${path}`).toBe(403);
      expect((await t.req(method, path, { token: staff.token, body })).status, `staff ${path}`).toBe(200);
      expect((await t.req(method, path, { token: admin.token, body })).status, `admin ${path}`).toBe(200);
    }
  });
});

describe("a quiet shop", () => {
  it("has nothing to report", async () => {
    await seedCatalog(t, staff.token, 20);
    expect(await get()).toMatchObject({ items: [], dismissed: 0, counts: { critical: 0, warning: 0, info: 0 }, generatedAt: t.clock.now().toISOString() });
  });
});

describe("alerts appear and clear as the shop changes", () => {
  it("stock: out of stock is critical, shows what is on order, and clears when stock arrives", async () => {
    await seedCatalog(t, staff.token, 0);
    const first = await get();
    expect(first.counts).toEqual({ critical: 2, warning: 0, info: 0 });
    expect(first.items.map((n: any) => n.key)).toEqual(["stock:TEE-BLUE:out", "stock:TEE-RED:out"]);
    expect(first.items[0]).toMatchObject({ type: "stock", level: "critical", href: "#/inventory", detail: "Nothing on order." });
    const po = (await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-RED", qty: 5 } })).body;
    expect((await get()).items.find((n: any) => n.key === "stock:TEE-RED:out").detail).toBe("5 on order.");
    await t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token });
    expect(await keysOf()).toEqual(["stock:TEE-BLUE:out"]);
  });

  it("shipping: a paid order is flagged after a day, links to the order, and clears when shipped", async () => {
    await seedCatalog(t, staff.token, 20);
    const id = await paidOrder();
    expect(await keysOf()).toEqual([]);
    await later(DAY - 60_000);
    expect(await keysOf()).toEqual([]); // not yet a full day
    await later(120_000);
    const n = (await get()).items[0];
    expect(n).toMatchObject({ key: `shipping:${id}`, type: "shipping", level: "warning", title: "1 paid order waiting to ship", href: `#/orders/${id}` });
    await t.req("POST", `/orders/${id}/fulfill`, { token: staff.token, key: key("f") });
    expect(await keysOf()).toEqual([]);
  });

  it("shipping: becomes critical after three days", async () => {
    await seedCatalog(t, staff.token, 20);
    await paidOrder();
    await later(3 * DAY + HOUR);
    expect((await get()).items[0]).toMatchObject({ level: "critical" });
  });

  it("purchasing: a purchase order is late after two weeks, and clears when it arrives", async () => {
    await seedCatalog(t, staff.token, 20);
    const po = (await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-RED", qty: 5 } })).body;
    await later(13 * DAY);
    expect(await keysOf()).toEqual([]);
    await later(2 * DAY);
    expect((await get()).items[0]).toMatchObject({ key: `purchasing:${po.id}`, type: "purchasing", title: "1 purchase order overdue" });
    await t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token });
    expect(await keysOf()).toEqual([]);
  });

  it("promotions: one about to end is flagged, one that has run out of uses is flagged, and pausing clears them", async () => {
    await seedCatalog(t, staff.token, 20);
    const ends = new Date(t.clock.now().getTime() + 2 * DAY).toISOString();
    const soon = (await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: { name: "Flash", code: "FLASH", priority: 0, endsAt: ends, effect: { type: "percent", bps: 1000, target: { kind: "all" } } } })).body;
    const once = (await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: { name: "One use", code: "ONCE", priority: 1, maxUses: 1, effect: { type: "percent", bps: 500, target: { kind: "all" } } } })).body;
    expect(await keysOf()).toEqual([`promotion:${soon.id}:ending`]);
    const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
    await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 1 } });
    await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard", couponCodes: ["ONCE"] } });
    expect((await keysOf()).sort()).toEqual([`promotion:${once.id}:used_up`, `promotion:${soon.id}:ending`].sort());
    await t.req("POST", `/admin/promotions/${soon.id}/pause`, { token: admin.token });
    expect(await keysOf()).toEqual([`promotion:${once.id}:used_up`]);
  });

  it("the books: not balancing is critical; the answer is kept for half a minute, then checked again", async () => {
    await seedCatalog(t, staff.token, 20);
    expect(await keysOf()).toEqual([]); // checked now, and balanced
    const real = t.services.returns.reconcile.bind(t.services.returns);
    t.services.returns.reconcile = ((c: string) => ({ ...real(c), balanced: false, problems: ["order o1: the ledger and the settlements disagree"] })) as typeof real;
    expect(await keysOf()).toEqual([]); // still within the kept answer
    await later(31_000);
    const n = (await get()).items[0];
    expect(n).toMatchObject({ key: "books:unbalanced", level: "critical", title: "The books do not balance", detail: "order o1: the ledger and the settlements disagree" });
    t.services.returns.reconcile = real;
    await later(31_000);
    expect(await keysOf()).toEqual([]);
  });
});

describe("dismissing", () => {
  async function twoAlerts() {
    await seedCatalog(t, staff.token, 0); // two items out of stock
    return ["stock:TEE-BLUE:out", "stock:TEE-RED:out"];
  }

  it("hides an alert for the person who dismissed it, and only for them", async () => {
    const [blue, red] = await twoAlerts();
    const other = await t.user("staff", "other");
    expect((await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [blue] } })).body).toEqual({ dismissed: 1 });
    expect(await get()).toMatchObject({ dismissed: 1, counts: { critical: 1, warning: 0, info: 0 } });
    expect(await keysOf()).toEqual([red]);
    expect(await keysOf(other)).toEqual([blue, red]);
    expect(await keysOf(admin)).toEqual([blue, red]);
  });

  it("dismissing twice, or dismissing several at once, is harmless", async () => {
    const [blue, red] = await twoAlerts();
    await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [blue, blue] } });
    await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [blue, red] } });
    expect(await get()).toMatchObject({ items: [], dismissed: 2 });
  });

  it("only real, current alerts are stored; anything else is ignored", async () => {
    await twoAlerts();
    const r = await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: ["stock:NOT-A-THING:out", "shipping:nope", "books:unbalanced"] } });
    expect(r.body).toEqual({ dismissed: 0 });
    expect([...(await t.services.notificationState.dismissed(staff.id))]).toEqual([]);
  });

  it("is forgotten once the problem is gone, so a problem that returns is announced again", async () => {
    const [, red] = await twoAlerts();
    await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [red] } });
    expect([...(await t.services.notificationState.dismissed(staff.id))]).toEqual([red]);
    await t.req("POST", "/inventory/TEE-RED/receive", { token: staff.token, body: { qty: 5, ref: "delivery-1" } }); // fixed
    await get(); // looking is enough to tidy up
    expect([...(await t.services.notificationState.dismissed(staff.id))]).toEqual([]);
    // sell it all again: the alert is a fresh one and is shown
    const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
    await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 5 } });
    await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard" } });
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    await t.req("POST", `/orders/${id}/fulfill`, { token: staff.token, key: key("f") });
    expect(await keysOf()).toContain(red);
  });

  it("bringing them back restores only your own", async () => {
    const [blue, red] = await twoAlerts();
    const other = await t.user("staff", "other");
    await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [blue, red] } });
    await t.req("POST", "/admin/notifications/dismiss", { token: other.token, body: { keys: [blue] } });
    expect((await t.req("POST", "/admin/notifications/restore", { token: staff.token })).body).toEqual({ restored: 2 });
    expect(await keysOf()).toEqual([blue, red]);
    expect(await keysOf(other)).toEqual([red]); // theirs is untouched
  });

  it("rejects malformed requests", async () => {
    await twoAlerts();
    const bad: unknown[] = [{}, { keys: [] }, { keys: "stock:A:out" }, { keys: [5] }, { keys: ["no colon"] }, { keys: ["UPPER:x"] }, { keys: ["stock:a b"] }, { keys: ["stock:A:out"], extra: 1 }, { keys: Array.from({ length: 101 }, (_, i) => `stock:S${i}:out`) }, { keys: ["stock:" + "x".repeat(101)] }];
    for (const body of bad) expect((await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body })).status, JSON.stringify(body).slice(0, 60)).toBe(400);
  });

  it("leaves no trace in the audit trail, because it is a personal preference", async () => {
    const [blue] = await twoAlerts();
    const before = (await t.req("GET", "/admin/audit?limit=100", { token: admin.token })).body.total;
    await t.req("POST", "/admin/notifications/dismiss", { token: staff.token, body: { keys: [blue] } });
    await t.req("POST", "/admin/notifications/restore", { token: staff.token });
    expect((await t.req("GET", "/admin/audit?limit=100", { token: admin.token })).body.total).toBe(before);
  });
});

describe("on a realistically busy shop", () => {
  it("every alert is complete, and the shipping alert agrees with the order list", async () => {
    const NOW = new Date("2026-06-17T12:00:00Z");
    const busy = await createTestApp({ RATE_LIMIT_MAX: "100000" }, undefined, { now: NOW, seed: { days: 45, customers: 40, seed: 11 } });
    const s = await busy.user("staff");
    const body = (await busy.req("GET", "/admin/notifications", { token: s.token })).body;
    expect(body.items.length).toBeGreaterThan(0);
    for (const n of body.items) {
      expect(n).toMatchObject({ key: expect.stringMatching(/^[a-z]+:/), type: expect.any(String), level: expect.stringMatching(/^(critical|warning|info)$/), title: expect.any(String), detail: expect.any(String) });
      expect(n.href.startsWith("#/")).toBe(true);
    }
    expect(body.counts.critical + body.counts.warning + body.counts.info).toBe(body.items.length);

    // Cross-check against the order list: paid orders that have waited at least a day.
    const paid: Array<{ id: string; at: number }> = [];
    for (let offset = 0; ; offset += 100) {
      const page = (await busy.req("GET", `/orders?state=paid&limit=100&offset=${offset}`, { token: s.token })).body.orders as any[];
      for (const o of page) paid.push({ id: o.id, at: Date.parse(o.history.find((h: any) => h.to === "paid").at) });
      if (page.length < 100) break;
    }
    const waiting = paid.filter((o) => NOW.getTime() - o.at >= DAY).sort((a, b) => a.at - b.at);
    const shipping = body.items.find((n: any) => n.type === "shipping");
    if (waiting.length === 0) expect(shipping).toBeUndefined();
    else {
      expect(shipping.key).toBe(`shipping:${waiting[0]?.id}`);
      expect(shipping.title).toBe(`${waiting.length} paid order${waiting.length === 1 ? "" : "s"} waiting to ship`);
    }
  });
});
