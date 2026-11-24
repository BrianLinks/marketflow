import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createCategory, createProduct, createVariant } from "@marketflow/catalog";
import { InventoryService } from "@marketflow/inventory";
import { money } from "@marketflow/money";
import { type Order, type OrderQuote, OrderService } from "@marketflow/orders";
import { type PaidOrder, ReturnService } from "@marketflow/refunds";
import {
  MIGRATIONS, migrate, openDatabase, SqliteAnalytics, SqlitePromotionUsage, SqliteCatalogRepository, SqliteInventoryStore, SqliteJournal, SqliteOps,
  SqliteOrderRepository, SqliteReturnStore, SqliteSettlementLog, SqliteUserRepository,
} from "../src/index.js";

const usd = (n: number) => money(n, "USD");
const day = (d: number, h = 10) => new Date(Date.UTC(2026, 4, d, h)); // 2026-05-<d> at <h>:00 UTC
const range = (a: number, b: number) => ({ from: day(a, 0), to: day(b, 0) });

class Clock {
  constructor(public t = day(1, 0)) {}
  now = () => this.t;
  set(t: Date) {
    this.t = t;
  }
}

function paidFrom(order: Order, charged: number): PaidOrder {
  const q = order.quote;
  if (!q) {
    return { orderId: order.id, currency: "USD", taxInclusive: false, lines: order.lines.map((l) => ({ sku: l.sku, qty: l.qty, net: usd(l.unitPrice.amount * l.qty), tax: usd(0) })), shipping: usd(0), shippingTax: usd(0), totalPaid: usd(charged) };
  }
  return { orderId: order.id, currency: "USD", taxInclusive: false, lines: q.lines.map((l) => ({ sku: l.sku, qty: l.qty, net: l.net, tax: l.tax })), shipping: q.shipping, shippingTax: usd(0), totalPaid: q.total };
}

function shop() {
  const db = openDatabase();
  const clock = new Clock();
  const inventory = new InventoryService(new SqliteInventoryStore(db), { clock: clock.now });
  const settlements = new SqliteSettlementLog(db);
  const returns = new ReturnService({
    journal: new SqliteJournal(db), settlements, store: new SqliteReturnStore(db), settleSales: false, clock: clock.now,
    restock: { receive: (sku, qty, ref) => inventory.receiveOnce(sku, qty, ref) },
  });
  const orders = new OrderService({
    orders: new SqliteOrderRepository(db), inventory, clock: clock.now,
    payments: { charge: async (r) => (settlements.append({ ref: `sale:${r.orderId}`, amount: r.amount.amount, currency: "USD", at: clock.now() }), { status: "approved", reference: "ok" }) },
    hooks: {
      afterCharge: (o, c) => returns.recordSale(`sale:${o.id}`, paidFrom(o, c.amount.amount)),
      afterFulfilled: (o) => returns.markFulfilled(`f:${o.id}`, o.id),
    },
  });
  return { db, clock, inventory, orders, returns, analytics: new SqliteAnalytics(db), orderRepo: new SqliteOrderRepository(db) };
}

type Shop = ReturnType<typeof shop>;

async function cart(s: Shop, id: string, customer: string, lines: Array<[string, number, number]>) {
  await s.orders.createCart(`c-${id}`, id, "USD", customer);
  for (const [sku, qty, price] of lines) await s.orders.addItem(`a-${id}-${sku}`, id, sku, qty, usd(price));
}

const promoQuote = (): OrderQuote => ({
  inputs: { couponCodes: ["SAVE10"] }, taxInclusive: false,
  lines: [{ sku: "SKU-B", qty: 1, gross: usd(2500), discount: usd(250), net: usd(2250), tax: usd(0) }],
  subtotal: usd(2500), discountTotal: usd(250), shipping: usd(0), taxTotal: usd(0), total: usd(2250),
  appliedPromotions: [{ id: "p1", name: "Save 10%", discount: usd(250) }], rejectedCodes: [],
});

/** Three days of trading, played through the real services. */
async function story() {
  const s = shop();
  const users = new SqliteUserRepository(s.db);
  for (const [id, role] of [["alice", "customer"], ["bob", "customer"], ["carol", "customer"], ["staff1", "staff"]] as const) {
    await users.create({ id, email: `${id}@example.com`, role, passwordHash: "x", createdAt: day(1, 0) });
  }
  const catalog = new SqliteCatalogRepository(s.db);
  await catalog.saveCategory(createCategory("c1", "Shirts"));
  await catalog.saveProduct(createProduct("p1", "Tee", "c1"));
  await catalog.saveVariant(createVariant("SKU-A", "p1", usd(1000), day(1, 0), { colour: "red" }));
  await catalog.saveVariant(createVariant("SKU-B", "p1", usd(2500), day(1, 0)));
  await catalog.saveProduct({ ...createProduct("p2", "Retired", "c1"), active: false });
  await catalog.saveVariant(createVariant("SKU-C", "p2", usd(100), day(1, 0)));

  s.clock.set(day(1, 0));
  await s.inventory.receive("SKU-A", 20, "po");
  await s.inventory.receive("SKU-B", 10, "po");

  s.clock.set(day(1)); // day 1: alice buys 2 x A (20.00) and it ships
  await cart(s, "o1", "alice", [["SKU-A", 2, 1000]]);
  await s.orders.checkout("k1", "o1");
  await s.orders.pay("p1", "o1");
  await s.orders.fulfill("f1", "o1");

  s.clock.set(day(2)); // day 2: alice buys B with a coupon (22.50)
  await cart(s, "o2", "alice", [["SKU-B", 1, 2500]]);
  await s.orders.checkout("k2", "o2", promoQuote());
  await s.orders.pay("p2", "o2");
  await s.orders.fulfill("f2", "o2");

  s.clock.set(day(2, 12)); // bob checks out but never pays
  await cart(s, "o3", "bob", [["SKU-A", 1, 1000]]);
  await s.orders.checkout("k3", "o3");

  s.clock.set(day(3)); // day 3: one A comes back from alice, and carol starts a cart
  await s.returns.requestReturn("r1", "o1", [{ sku: "SKU-A", qty: 1, condition: "resellable" }]);
  await cart(s, "o4", "carol", [["SKU-A", 1, 1000]]);
  s.clock.set(day(4, 0));
  return s;
}

describe("sales", () => {
  it("net sales are cash in minus cash refunded", async () => {
    const s = await story();
    expect(await s.analytics.netSales(range(1, 4), "USD")).toBe(2000 + 2250 - 1000);
    expect(await s.analytics.netSales(range(1, 2), "USD")).toBe(2000);
    expect(await s.analytics.netSales(range(3, 4), "USD")).toBe(-1000);
    expect(await s.analytics.netSales(range(1, 4), "KES")).toBe(0);
  });

  it("daily sales list each day with movement, with the count of paid orders", async () => {
    const s = await story();
    expect(await s.analytics.dailySales(range(1, 4), "USD")).toEqual([
      { day: "2026-05-01", net: 2000, orders: 1 },
      { day: "2026-05-02", net: 2250, orders: 1 },
      { day: "2026-05-03", net: -1000, orders: 0 },
    ]);
  });

  it("the ranges are half-open: an instant exactly at the end belongs to the next range", async () => {
    const s = await story();
    s.clock.set(day(5, 0));
    await cart(s, "edge", "alice", [["SKU-A", 1, 1000]]);
    await s.orders.checkout("ke", "edge");
    await s.orders.pay("pe", "edge"); // paid at exactly 2026-05-05T00:00:00Z
    expect(await s.analytics.netSales({ from: day(4, 0), to: day(5, 0) }, "USD")).toBe(0);
    expect(await s.analytics.netSales({ from: day(5, 0), to: day(6, 0) }, "USD")).toBe(1000);
  });

  it("is all zeros and empty lists on a brand new shop", async () => {
    const a = new SqliteAnalytics(openDatabase());
    expect(await a.netSales(range(1, 30), "USD")).toBe(0);
    expect(await a.dailySales(range(1, 30), "USD")).toEqual([]);
    expect(await a.orderCountsByState()).toEqual({});
    expect(await a.promotionStats(range(1, 30), "USD")).toEqual({ paidOrders: 0, revenue: 0, promoOrders: 0, promoRevenue: 0, discounts: 0, cartsCreated: 0, cartsPaid: 0 });
    expect(await a.stockPosition(day(1), range(1, 30))).toEqual([]);
    expect(await a.customers()).toEqual([]);
  });
});

describe("orders and catalog", () => {
  it("counts orders by state and by creation day", async () => {
    const s = await story();
    expect(await s.analytics.orderCountsByState()).toEqual({ fulfilled: 2, reserved: 1, cart: 1 });
    expect(await s.analytics.ordersCreated(range(2, 3))).toBe(2); // o2 and o3
    expect(await s.analytics.ordersCreated(range(1, 5))).toBe(4);
  });

  it("counts live products and SKUs, ignoring retired ones", async () => {
    const s = await story();
    expect(await s.analytics.catalogCounts()).toEqual({ products: 2, liveProducts: 1, liveVariants: 2 });
  });
});

describe("promotions", () => {
  it("measures promotion use, discounts and cart-to-paid conversion over the range", async () => {
    const s = await story();
    expect(await s.analytics.promotionStats(range(1, 4), "USD")).toEqual({
      paidOrders: 2, revenue: 4250, promoOrders: 1, promoRevenue: 2250, discounts: 250, cartsCreated: 4, cartsPaid: 2,
    });
  });

  it("only counts orders paid inside the range", async () => {
    const s = await story();
    const day1 = await s.analytics.promotionStats(range(1, 2), "USD");
    expect(day1).toMatchObject({ paidOrders: 1, revenue: 2000, promoOrders: 0, discounts: 0, cartsCreated: 1, cartsPaid: 1 });
  });
});

describe("stock", () => {
  it("reports on-hand, reserved, units sold in the look-back, and units on order", async () => {
    const s = await story();
    await new SqliteOps(s.db).createPurchaseOrder({ id: "po1", sku: "SKU-B", qty: 5, createdBy: "staff1", at: day(3) });
    const rows = await s.analytics.stockPosition(day(4, 0), range(1, 4));
    expect(rows.map((r) => r.sku)).toEqual(["SKU-A", "SKU-B"]); // the retired product's SKU is left out
    expect(rows[0]).toMatchObject({ sku: "SKU-A", productName: "Tee", attributes: { colour: "red" }, onHand: 19, reserved: 0, sold: 2, onOrder: 0 }); // bob's 15-minute hold has long expired
    expect(rows[1]).toMatchObject({ sku: "SKU-B", onHand: 9, reserved: 0, sold: 1, onOrder: 5 });
  });

  it("a live reservation counts as reserved", async () => {
    const s = await story();
    const justAfter = new Date(day(2, 12).getTime() + 5 * 60 * 1000); // 5 minutes after bob checked out
    expect((await s.analytics.stockPosition(justAfter, range(1, 4)))[0]).toMatchObject({ sku: "SKU-A", reserved: 1 });
  });

  it("an expired reservation no longer counts as reserved", async () => {
    const s = await story();
    const later = new Date(day(4, 0).getTime() + 3 * 3600 * 1000); // far past the 15-minute hold
    expect((await s.analytics.stockPosition(later, range(1, 4)))[0]?.reserved).toBe(0);
  });

  it("units sold only counts the look-back range", async () => {
    const s = await story();
    expect((await s.analytics.stockPosition(day(4, 0), range(3, 4)))[0]?.sold).toBe(0);
  });
});

describe("customers", () => {
  it("lists customers (not staff) with how many orders they paid and when", async () => {
    const s = await story();
    const rows = (await s.analytics.customers()).sort((a, b) => a.id.localeCompare(b.id));
    expect(rows.map((r) => r.id)).toEqual(["alice", "bob", "carol"]);
    expect(rows.map((r) => r.paidOrders)).toEqual([2, 0, 0]);
    expect(rows[0]?.lastPaidAt).toEqual(day(2));
    expect(rows[1]?.lastPaidAt).toBeNull();
  });
});

describe("order search and dates", () => {
  it("filters by state and customer, newest first, with paging", async () => {
    const s = await story();
    expect((await s.orderRepo.search({ state: "fulfilled", limit: 10, offset: 0 })).map((o) => o.id)).toEqual(["o2", "o1"]);
    expect((await s.orderRepo.search({ customerId: "alice", limit: 10, offset: 0 })).map((o) => o.id)).toEqual(["o2", "o1"]);
    expect((await s.orderRepo.search({ customerId: "alice", state: "reserved", limit: 10, offset: 0 })).map((o) => o.id)).toEqual([]);
    expect((await s.orderRepo.search({ limit: 2, offset: 1 })).map((o) => o.id)).toEqual(["o3", "o2"]);
    expect(await s.orderRepo.search({ state: "x'; DROP TABLE orders; --", limit: 5, offset: 0 })).toEqual([]);
    expect((await s.orderRepo.search({ limit: 10, offset: 0 })).length).toBe(4); // the table is intact
  });

  it("fills in the creation date for orders saved before the column existed", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db, MIGRATIONS.slice(0, 4));
    const body = JSON.stringify({ id: "old", history: [{ from: null, to: "cart", at: "2026-04-02T08:30:00.000Z" }] });
    db.prepare("INSERT INTO orders (id, state, version, body, customer_id) VALUES ('old', 'cart', 1, ?, 'x')").run(body);
    migrate(db);
    expect(db.prepare("SELECT created_at AS c FROM orders WHERE id = 'old'").get()).toEqual({ c: "2026-04-02T08:30:00.000Z" });
  });

  it("looks up many users at once", async () => {
    const s = await story();
    const found = await new SqliteUserRepository(s.db).findByIds(["alice", "carol", "alice", "nobody"]);
    expect([...found.keys()].sort()).toEqual(["alice", "carol"]);
  });
});

describe("purchase orders and the supplier outbox", () => {
  it("a purchase order is received once", async () => {
    const ops = new SqliteOps(openDatabase());
    const po = await ops.createPurchaseOrder({ id: "po1", sku: "SKU-A", qty: 10, createdBy: "staff1", at: day(1) });
    expect(po).toMatchObject({ status: "ordered", qty: 10, receivedAt: null });
    expect(await ops.markReceived("po1", day(2))).toBe(true);
    expect(await ops.markReceived("po1", day(3))).toBe(false);
    expect(await ops.getPurchaseOrder("po1")).toMatchObject({ status: "received", receivedAt: day(2) });
    expect(await ops.cancelPurchaseOrder("po1")).toBe(false); // too late to cancel
  });

  it("lists purchase orders newest first, optionally by status", async () => {
    const ops = new SqliteOps(openDatabase());
    for (const id of ["a", "b", "c"]) await ops.createPurchaseOrder({ id, sku: "SKU-A", qty: 1, createdBy: "s", at: day(1) });
    await ops.markReceived("b", day(2));
    expect((await ops.listPurchaseOrders(10, 0)).map((p) => p.id)).toEqual(["c", "b", "a"]);
    expect((await ops.listPurchaseOrders(10, 0, "ordered")).map((p) => p.id)).toEqual(["c", "a"]);
    expect((await ops.listPurchaseOrders(1, 1)).map((p) => p.id)).toEqual(["b"]);
  });

  it("the database rejects an impossible quantity or status", async () => {
    const db = openDatabase();
    expect(() => db.exec("INSERT INTO purchase_orders (id, sku, qty, status, created_by, created_at) VALUES ('x', 'SKU-A', 0, 'ordered', 's', 't')")).toThrow();
    expect(() => db.exec("INSERT INTO purchase_orders (id, sku, qty, status, created_by, created_at) VALUES ('y', 'SKU-A', 1, 'lost', 's', 't')")).toThrow();
  });

  it("keeps supplier messages, newest first", async () => {
    const ops = new SqliteOps(openDatabase());
    await ops.addMessage({ id: "m1", kind: "restock", recipient: "Acme", subject: "Restock A", body: "Please send 50", createdBy: "staff1", at: day(1) });
    await ops.addMessage({ id: "m2", kind: "restock", recipient: "Acme", subject: "Restock B", body: "Please send 20", createdBy: "staff1", at: day(2) });
    expect((await ops.listMessages(10, 0)).map((m) => m.id)).toEqual(["m2", "m1"]);
    expect((await ops.listMessages(10, 0))[0]).toMatchObject({ recipient: "Acme", createdAt: day(2) });
    expect((await ops.getMessage("m1"))?.subject).toBe("Restock A");
    expect(await ops.getMessage("nope")).toBeUndefined();
  });
});

describe("customer summaries", () => {
  const f = (extra: object = {}) => ({ currency: "USD", sort: "recent" as const, limit: 50, offset: 0, ...extra });

  it("totals what each customer paid minus what was refunded, and when they last paid", async () => {
    const s = await story();
    const { rows, total } = await s.analytics.customerSummaries(f({ sort: "name" }));
    expect(total).toBe(3); // the staff account is not a customer
    expect(rows.map((r) => [r.id, r.email, r.paidOrders, r.spend])).toEqual([
      ["alice", "alice@example.com", 2, 2000 + 2250 - 1000], // one unit came back
      ["bob", "bob@example.com", 0, 0], // checked out but never paid
      ["carol", "carol@example.com", 0, 0],
    ]);
    expect(rows[0]?.lastPaidAt).toEqual(day(2));
    expect(rows[1]?.lastPaidAt).toBeNull();
    expect(rows[0]?.joinedAt).toEqual(day(1, 0));
  });

  it("customer spend adds up to exactly the net sales in the books", async () => {
    const s = await story();
    const { rows } = await s.analytics.customerSummaries(f());
    expect(rows.reduce((sum, r) => sum + r.spend, 0)).toBe(await s.analytics.netSales(range(1, 5), "USD"));
  });

  it("sorts by recent signup, spend, orders paid, or name", async () => {
    const s = await story();
    const ids = async (sort: "recent" | "spend" | "orders" | "name") => (await s.analytics.customerSummaries(f({ sort }))).rows.map((r) => r.id);
    expect((await ids("spend"))[0]).toBe("alice");
    expect((await ids("orders"))[0]).toBe("alice");
    expect(await ids("name")).toEqual(["alice", "bob", "carol"]);
    expect(await ids("recent")).toEqual(["carol", "bob", "alice"]); // same signup time, so the newest record first
  });

  it("filters by how many orders were paid", async () => {
    const s = await story();
    const ids = async (extra: object) => (await s.analytics.customerSummaries(f({ sort: "name", ...extra }))).rows.map((r) => r.id);
    expect(await ids({ minPaid: 1 })).toEqual(["alice"]);
    expect(await ids({ maxPaid: 0 })).toEqual(["bob", "carol"]);
    expect(await ids({ minPaid: 2, maxPaid: 3 })).toEqual(["alice"]);
    expect(await ids({ minPaid: 4 })).toEqual([]);
  });

  it("searches emails without regard to case, and treats wildcards and quotes as plain text", async () => {
    const s = await story();
    const ids = async (search: string) => (await s.analytics.customerSummaries(f({ search }))).rows.map((r) => r.id);
    expect(await ids("ALI")).toEqual(["alice"]);
    expect(await ids("@EXAMPLE.com")).toHaveLength(3);
    for (const wild of ["%", "_", "a%e", "\\", "'; DROP TABLE users; --", "' OR '1'='1"]) expect(await ids(wild), wild).toEqual([]);
    expect((await s.analytics.customerSummaries(f())).total).toBe(3); // nothing was harmed
  });

  it("finds one customer by id, but never a staff account", async () => {
    const s = await story();
    expect((await s.analytics.customerSummaries(f({ id: "alice" }))).rows.map((r) => r.id)).toEqual(["alice"]);
    for (const id of ["staff1", "nobody"]) expect((await s.analytics.customerSummaries(f({ id }))).rows).toEqual([]);
  });

  it("pages, and reports the full total however small the page", async () => {
    const s = await story();
    const page = await s.analytics.customerSummaries(f({ sort: "name", limit: 1, offset: 1 }));
    expect(page.rows.map((r) => r.id)).toEqual(["bob"]);
    expect(page.total).toBe(3);
    expect((await s.analytics.customerSummaries(f({ limit: 5, offset: 10 }))).rows).toEqual([]);
  });

  it("only counts the requested currency", async () => {
    const s = await story();
    const { rows } = await s.analytics.customerSummaries(f({ currency: "KES" }));
    expect(rows.every((r) => r.paidOrders === 0 && r.spend === 0)).toBe(true);
  });
});

describe("promotion statistics", () => {
  it("counts the orders that paid with each promotion and the discount they got", async () => {
    const s = await story();
    expect(await s.analytics.promotionImpact("USD")).toEqual({ p1: { orders: 1, discount: 250 } });
    expect(await s.analytics.promotionImpact("KES")).toEqual({});
  });

  it("an order that paid with a promotion and was then cancelled no longer counts", async () => {
    const s = await story();
    await cart(s, "o5", "alice", [["SKU-B", 1, 2500]]);
    await s.orders.checkout("k5", "o5", promoQuote());
    await s.orders.pay("p5", "o5");
    expect((await s.analytics.promotionImpact("USD")).p1).toEqual({ orders: 2, discount: 500 });
    await s.orders.cancel("x5", "o5");
    expect((await s.analytics.promotionImpact("USD")).p1).toEqual({ orders: 1, discount: 250 });
  });

  it("counts the live uses each promotion holds, and drops them when released", async () => {
    const s = await story();
    const usage = new SqlitePromotionUsage(s.db);
    expect(await s.analytics.promotionClaims()).toEqual({});
    await usage.claim("o2", "alice", [{ promotionId: "p1" }], day(2));
    await usage.claim("o3", "bob", [{ promotionId: "p1" }, { promotionId: "p2" }], day(2));
    expect(await s.analytics.promotionClaims()).toEqual({ p1: 2, p2: 1 });
    await usage.release("o3");
    expect(await s.analytics.promotionClaims()).toEqual({ p1: 1 });
  });
});
