import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

let t: TestApp;
let admin: { id: string; token: string };
let staff: { id: string; token: string };
let alice: { id: string; token: string };
// Setting the shop up goes through the API too, so it leaves entries of its own; the tests look only at what comes after.
let base = { seq: 0, total: 0 };

beforeEach(async () => {
  t = await createTestApp();
  admin = await t.user("admin");
  staff = await t.user("staff");
  alice = await t.user("customer", "alice");
  await seedCatalog(t, staff.token, 20);
  const setup = await trail();
  base = { seq: setup.entries[0]?.seq ?? 0, total: setup.total };
});

const trail = async (query = "") => (await t.req("GET", `/admin/audit?limit=100${query}`, { token: admin.token })).body;
const entries = async (query = "") => ((await trail(query)).entries as any[]).filter((e) => e.seq > base.seq);
const total = async () => (await trail()).total - base.total;
const settings = { pricesIncludeTax: false, shippingTaxCategory: "standard", taxRules: [], shippingMethods: [{ id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 5000, feeMinor: 500 }] }], promotions: [] };
const percent = (extra: object = {}) => ({ name: "Flash 20%", code: "FLASH20", priority: 0, effect: { type: "percent", bps: 2000, target: { kind: "all" } }, ...extra });

describe("nothing can slip through unrecorded", () => {
  it("every route that changes something is either audited or says why it is not", async () => {
    const changing = t.app.routeTable.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method));
    expect(changing.length).toBeGreaterThan(20); // the check is looking at the real routes
    const undeclared = changing.filter((r) => !r.audit && !r.noAudit).map((r) => `${r.method} ${r.url}`);
    expect(undeclared, "these routes change data but are neither audited nor given a reason").toEqual([]);
  });

  it("no route claims both, every exemption has a real reason, and audited routes are never public", () => {
    const changing = t.app.routeTable.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method));
    expect(changing.filter((r) => r.audit && r.noAudit).map((r) => r.url)).toEqual([]);
    expect(changing.filter((r) => r.noAudit && r.noAudit.length < 15).map((r) => r.url)).toEqual([]);
    expect(changing.filter((r) => r.audit && r.access === "public").map((r) => r.url)).toEqual([]);
  });

  it("action names are unique and written the same way", () => {
    const actions = t.app.routeTable.filter((r) => r.audit).map((r) => r.audit as string);
    expect(new Set(actions).size).toBe(actions.length);
    expect(actions.every((a) => /^[a-z]+\.[a-z_]+$/.test(a))).toBe(true);
  });

  it("only shoppers' own actions, sign-in, and a person's own notification choices are exempt", () => {
    const exempt = t.app.routeTable.filter((r) => r.noAudit).map((r) => `${r.method} ${r.url}`).sort();
    expect(exempt).toEqual([
      "DELETE /orders/:id/items/:sku", "POST /admin/notifications/dismiss", "POST /admin/notifications/restore", "POST /auth/login",
      "POST /auth/register", "POST /orders", "POST /orders/:id/checkout", "POST /orders/:id/items", "POST /orders/:id/pay", "POST /orders/:id/quote",
    ]);
  });
});

describe("each kind of change leaves exactly one entry", () => {
  async function one(action: string) {
    const found = (await entries(`&action=${action}`)).filter((e) => e.action === action);
    expect(found, action).toHaveLength(1);
    return found[0];
  }

  it("creating accounts, categories and products", async () => {
    await t.req("POST", "/admin/users", { token: admin.token, body: { email: "new.staff@example.com", password: "SuperSecret-123", role: "staff" } });
    expect(await one("user.create")).toMatchObject({ actor: { id: admin.id, role: "admin" }, subject: { type: "user" }, summary: "Created staff account new.staff@example.com", details: { role: "staff" } });
    const cat = (await t.req("POST", "/categories", { token: staff.token, body: { name: "Lighting" } })).body;
    expect(await one("category.create")).toMatchObject({ actor: { id: staff.id, role: "staff" }, subject: { type: "category", id: cat.id }, summary: "Created category Lighting" });
    const product = (await t.req("POST", "/products", { token: staff.token, body: { name: "Lamp", categoryId: cat.id, variants: [{ sku: "LAMP-1", priceMinor: 2500 }] } })).body;
    expect(await one("product.create")).toMatchObject({ subject: { type: "product", id: product.id }, summary: "Added product Lamp", details: { skus: ["LAMP-1"] } });
  });

  it("hiding a product and changing a price, with the old and new price", async () => {
    const product = (await t.req("GET", "/admin/products", { token: staff.token })).body.products[0];
    await t.req("PATCH", `/products/${product.id}`, { token: staff.token, body: { active: false } });
    expect(await one("product.update")).toMatchObject({ subject: { id: product.id }, summary: `Hid product ${product.name}`, details: { active: false } });
    t.clock.advance(60_000);
    const sku = product.variants[0].sku;
    const before = product.variants[0].price.amount;
    await t.req("PATCH", `/variants/${sku}/price`, { token: (await t.user("staff", "later")).token, body: { priceMinor: before + 250 } });
    const e = await one("price.change");
    expect(e).toMatchObject({ subject: { type: "variant", id: sku }, details: { sku, from: before, to: before + 250, currency: "USD" } });
    expect(e.summary).toBe(`Changed the price of ${sku} from ${(before / 100).toFixed(2)} USD to ${((before + 250) / 100).toFixed(2)} USD`);
  });

  it("adding stock by hand, and the pricing rules", async () => {
    await t.req("POST", "/inventory/TEE-RED/receive", { token: staff.token, body: { qty: 7, ref: "found-in-back" } });
    expect(await one("stock.receive")).toMatchObject({ subject: { id: "TEE-RED" }, summary: "Added 7 × TEE-RED to stock", details: { qty: 7, ref: "found-in-back" } });
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    expect(await one("pricing.update")).toMatchObject({ actor: { role: "admin" }, subject: { type: "pricing", id: "settings" }, summary: "Updated the pricing rules", details: { promotions: 0, taxRules: 0, shippingMethods: 1 } });
  });

  it("promotions: create, edit (saying what changed), pause, resume, delete", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const made = (await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: percent() })).body;
    expect(await one("promotion.create")).toMatchObject({ subject: { type: "promotion", id: made.id }, summary: "Created promotion Flash 20%", details: { code: "FLASH20" } });
    await t.req("PUT", `/admin/promotions/${made.id}`, { token: admin.token, body: percent({ name: "Flash 25%", effect: { type: "percent", bps: 2500, target: { kind: "all" } } }) });
    expect(await one("promotion.update")).toMatchObject({ summary: "Edited promotion Flash 25% (effect, name)", details: { changed: ["effect", "name"] } });
    await t.req("POST", `/admin/promotions/${made.id}/pause`, { token: admin.token });
    expect(await one("promotion.pause")).toMatchObject({ summary: "Paused promotion Flash 25%" });
    await t.req("POST", `/admin/promotions/${made.id}/resume`, { token: admin.token });
    expect(await one("promotion.resume")).toMatchObject({ summary: "Resumed promotion Flash 25%" });
    await t.req("DELETE", `/admin/promotions/${made.id}`, { token: admin.token });
    expect(await one("promotion.delete")).toMatchObject({ summary: "Deleted promotion Flash 25%", details: { name: "Flash 25%", code: "FLASH20" } });
  });

  it("purchasing: order, receive, cancel, and a supplier message", async () => {
    const po = (await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-RED", qty: 9 } })).body;
    expect(await one("purchase.create")).toMatchObject({ subject: { type: "purchase_order", id: po.id }, summary: "Ordered 9 × TEE-RED", details: { sku: "TEE-RED", qty: 9 } });
    await t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token });
    expect(await one("purchase.receive")).toMatchObject({ summary: "Received 9 × TEE-RED" });
    const po2 = (await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-BLUE", qty: 4 } })).body;
    await t.req("POST", `/admin/purchase-orders/${po2.id}/cancel`, { token: staff.token });
    expect(await one("purchase.cancel")).toMatchObject({ summary: "Cancelled the order of 4 × TEE-BLUE" });
    await t.req("POST", "/admin/supplier-messages", { token: staff.token, key: key("m"), body: { sku: "TEE-RED", recipient: "Acme" } });
    expect((await one("supplier.message")).summary).toBe("Drafted a message to Acme: Restock request: Tee");
  });

  it("orders: shipping, cancelling and returning, with who did it", async () => {
    const buy = async () => {
      const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
      await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 2 } });
      await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard" } });
      await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
      return id;
    };
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const a = await buy();
    await t.req("POST", `/orders/${a}/fulfill`, { token: staff.token, key: key("f") });
    expect(await one("order.ship")).toMatchObject({ actor: { id: staff.id }, subject: { type: "order", id: a }, summary: `Shipped order ${a.slice(-8)}` });
    await t.req("POST", `/orders/${a}/returns`, { token: staff.token, key: key("r"), body: { items: [{ sku: "TEE-RED", qty: 1, condition: "resellable" }] } });
    const ret = await one("order.return");
    expect(ret).toMatchObject({ subject: { id: a }, details: { items: [{ sku: "TEE-RED", qty: 1, condition: "resellable" }], refund: { currency: "USD" } } });
    expect(ret.summary).toMatch(new RegExp(`^Processed a return on order ${a.slice(-8)}: refunded \\d+\\.\\d{2} USD$`));
    const b = await buy();
    await t.req("POST", `/orders/${b}/cancel`, { token: staff.token, key: key("x") });
    expect(await one("order.cancel")).toMatchObject({ subject: { id: b }, summary: `Cancelled order ${b.slice(-8)}`, details: { refundDue: expect.anything() } });
  });
});

describe("what is not recorded", () => {
  it("a shopper's own actions, including cancelling their own order", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const before = await total();
    const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
    await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 1 } });
    await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard" } });
    expect((await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("x") })).status).toBe(200);
    expect(await total()).toBe(before);
  });

  it("requests that fail: refused, invalid, or not found", async () => {
    const before = await total();
    expect((await t.req("PATCH", "/variants/NOPE-1/price", { token: staff.token, body: { priceMinor: 500 } })).status).toBe(404);
    expect((await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: -5 } })).status).toBe(400);
    expect((await t.req("PATCH", "/variants/TEE-RED/price", { token: alice.token, body: { priceMinor: 500 } })).status).toBe(403);
    expect((await t.req("PATCH", "/variants/TEE-RED/price", { body: { priceMinor: 500 } })).status).toBe(401);
    expect((await t.req("POST", "/admin/promotions", { token: staff.token, key: key("p"), body: percent() })).status).toBe(403);
    expect((await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: { name: "x" } })).status).toBe(400);
    expect((await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("p"), body: { sku: "GHOST-1", qty: 1 } })).status).toBe(404);
    expect(await total()).toBe(before);
  });

  it("a repeated request is recorded once", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const k = key("p");
    expect((await t.req("POST", "/admin/promotions", { token: admin.token, key: k, body: percent() })).status).toBe(201);
    expect((await t.req("POST", "/admin/promotions", { token: admin.token, key: k, body: percent() })).status).toBe(200); // the replay
    const po = key("po");
    await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: po, body: { sku: "TEE-RED", qty: 3 } });
    await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: po, body: { sku: "TEE-RED", qty: 3 } });
    expect((await entries()).filter((e) => e.action === "promotion.create")).toHaveLength(1);
    expect((await entries()).filter((e) => e.action === "purchase.create")).toHaveLength(1);
  });

  it("shipping or returning twice with the same key is recorded once, even though the repeat looks exactly like the original", async () => {
    // These answer a repeat just as they answered the first time, so only the idempotency key tells them apart.
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const id = (await t.req("POST", "/orders", { token: alice.token, key: key("c") })).body.id as string;
    await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("i"), body: { sku: "TEE-RED", qty: 2 } });
    await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: { region: "KE", shippingMethodId: "standard" } });
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    const ship = key("f");
    const first = await t.req("POST", `/orders/${id}/fulfill`, { token: staff.token, key: ship });
    const again = await t.req("POST", `/orders/${id}/fulfill`, { token: staff.token, key: ship });
    expect([first.status, again.status]).toEqual([200, 200]);
    const ret = key("r");
    const items = [{ sku: "TEE-RED", qty: 1, condition: "resellable" }];
    const r1 = await t.req("POST", `/orders/${id}/returns`, { token: staff.token, key: ret, body: { items } });
    const r2 = await t.req("POST", `/orders/${id}/returns`, { token: staff.token, key: ret, body: { items } });
    expect([r1.status, r2.status]).toEqual([201, 201]);
    const actions = (await entries()).map((e) => e.action);
    expect(actions.filter((a) => a === "order.ship")).toHaveLength(1);
    expect(actions.filter((a) => a === "order.return")).toHaveLength(1);
    // while a genuinely new return (a new key) is a new entry
    await t.req("POST", `/orders/${id}/returns`, { token: staff.token, key: key("r2"), body: { items } });
    expect((await entries()).filter((e) => e.action === "order.return")).toHaveLength(2);
  });

  it("doing nothing: pausing what is paused, receiving what arrived, saving unchanged terms", async () => {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const made = (await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: percent() })).body;
    for (let i = 0; i < 3; i++) await t.req("POST", `/admin/promotions/${made.id}/pause`, { token: admin.token });
    await t.req("POST", `/admin/promotions/${made.id}/resume`, { token: admin.token });
    await t.req("POST", `/admin/promotions/${made.id}/resume`, { token: admin.token });
    await t.req("PUT", `/admin/promotions/${made.id}`, { token: admin.token, body: percent() }); // same terms
    const po = (await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-RED", qty: 3 } })).body;
    for (let i = 0; i < 3; i++) await t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token });
    const actions = (await entries()).map((e) => e.action);
    expect(actions.filter((a) => a === "promotion.pause")).toHaveLength(1);
    expect(actions.filter((a) => a === "promotion.resume")).toHaveLength(1);
    expect(actions.filter((a) => a === "promotion.update")).toHaveLength(0);
    expect(actions.filter((a) => a === "purchase.receive")).toHaveLength(1);
  });

  it("passwords never appear anywhere in the trail", async () => {
    await t.req("POST", "/admin/users", { token: admin.token, body: { email: "someone@example.com", password: "Hunter2-NeverLogMe", role: "staff" } });
    const everything = JSON.stringify(await trail());
    expect(everything).toContain("someone@example.com");
    expect(everything).not.toContain("Hunter2-NeverLogMe");
    expect(everything.toLowerCase()).not.toContain("password");
  });

  it("a problem writing the trail never turns a completed change into an error", async () => {
    t.services.audit.record = async () => { throw new Error("disk full"); };
    const r = await t.req("POST", "/admin/purchase-orders", { token: staff.token, key: key("po"), body: { sku: "TEE-RED", qty: 3 } });
    expect(r.status).toBe(201);
    expect((await t.req("GET", "/admin/purchase-orders", { token: staff.token })).body.purchaseOrders).toHaveLength(1);
  });
});

describe("reading the trail", () => {
  it("is for administrators only", async () => {
    expect((await t.req("GET", "/admin/audit")).status).toBe(401);
    expect((await t.req("GET", "/admin/audit", { token: staff.token })).status).toBe(403);
    expect((await t.req("GET", "/admin/audit", { token: alice.token })).status).toBe(403);
    expect((await t.req("GET", "/admin/audit", { token: admin.token })).status).toBe(200);
  });

  it("cannot be written to or removed from over HTTP", async () => {
    await t.req("POST", "/inventory/TEE-RED/receive", { token: staff.token, body: { qty: 1, ref: "one-more" } });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      expect((await t.req(method, "/admin/audit", { token: admin.token, body: {} })).status, method).toBe(404);
      expect((await t.req(method, "/admin/audit/1", { token: admin.token, body: {} })).status, method).toBe(404);
    }
    expect(await total()).toBe(1);
  });

  async function busy() {
    await t.req("PUT", "/admin/pricing", { token: admin.token, body: settings });
    const made = (await t.req("POST", "/admin/promotions", { token: admin.token, key: key("p"), body: percent() })).body;
    t.clock.advance(3600_000 * 5); // sign-ins last an hour, so everyone signs in again
    const later = await t.user("staff", "later");
    await t.req("POST", "/inventory/TEE-RED/receive", { token: later.token, body: { qty: 5, ref: "late-delivery" } });
    admin = await t.user("admin", "adminlater");
    await t.req("POST", `/admin/promotions/${made.id}/pause`, { token: admin.token });
    return { made, later };
  }

  it("lists newest first, with who, what, to what, and when", async () => {
    await busy();
    const e = await entries();
    expect(e.map((x) => x.action)).toEqual(["promotion.pause", "stock.receive", "promotion.create", "pricing.update"]);
    expect(e[0]).toMatchObject({ actor: { email: expect.stringMatching(/^admin/), role: "admin" }, subject: { type: "promotion" } });
    expect(Date.parse(e[0].at)).toBeGreaterThan(Date.parse(e[3].at));
    expect(e.every((x) => typeof x.seq === "number" && x.summary.length > 0)).toBe(true);
  });

  it("filters by action, group, person, subject, words and time", async () => {
    const { made, later } = await busy();
    expect((await entries("&action=stock.receive")).map((e) => e.action)).toEqual(["stock.receive"]);
    expect((await entries("&action=promotion.")).map((e) => e.action)).toEqual(["promotion.pause", "promotion.create"]);
    expect((await entries(`&actor=${later.id}`)).map((e) => e.action)).toEqual(["stock.receive"]);
    expect((await entries(`&subjectType=promotion&subjectId=${made.id}`)).map((e) => e.action)).toEqual(["promotion.pause", "promotion.create"]);
    expect((await entries("&q=FLASH")).map((e) => e.action)).toEqual(["promotion.pause", "promotion.create"]);
    const cut = new Date(t.clock.now().getTime() - 3600_000).toISOString();
    expect((await entries(`&from=${cut}`)).map((e) => e.action)).toEqual(["promotion.pause", "stock.receive"]);
    expect((await entries(`&to=${cut}`)).map((e) => e.action)).toEqual(["promotion.create", "pricing.update"]);
  });

  it("pages, reports the full count, and lists the actions that exist", async () => {
    await busy();
    const page = (await t.req("GET", "/admin/audit?limit=2&offset=1", { token: admin.token })).body;
    expect(page.entries.map((e: any) => e.action)).toEqual(["stock.receive", "promotion.create"]);
    expect(page).toMatchObject({ total: base.total + 4, limit: 2, offset: 1 });
    expect(page.actions).toEqual(expect.arrayContaining(["pricing.update", "promotion.create", "promotion.pause", "stock.receive"]));
    expect([...page.actions].sort()).toEqual(page.actions); // in a steady order for menus
  });

  it("treats odd search text as plain text and refuses bad parameters", async () => {
    await busy();
    // A literal "%" really does appear in "Flash 20%", so it must find exactly those; as a wildcard it would find everything.
    expect((await trail(`&q=${encodeURIComponent("%")}`)).total).toBe(2); // the created and the paused entry
    for (const odd of ["%%", "__", "20_", "' OR 1=1 --", "\\"]) expect((await trail(`&q=${encodeURIComponent(odd)}`)).total, odd).toBe(0);
    expect(await total()).toBe(4);
    for (const bad of ["limit=0", "limit=101", "offset=-1", "action=Price.Change", "action=a.b.c", "from=yesterday", "from=2026-06-02&to=2026-06-01", "actor=a b", "bogus=1", "subjectType=A"]) {
      expect((await t.req("GET", `/admin/audit?${bad}`, { token: admin.token })).status, bad).toBe(400);
    }
  });
});
