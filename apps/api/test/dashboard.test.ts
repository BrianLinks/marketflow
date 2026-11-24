import { beforeAll, describe, expect, it } from "vitest";
import { signToken } from "../src/auth/tokens.js";
import { stockWarnings } from "../src/metrics.js";
import { createTestApp, SECRET, type TestApp } from "./helpers.js";

const NOW = new Date("2026-06-17T12:00:00Z");
let t: TestApp;
let staff: string;
let admin: string;
let customerToken: string;

beforeAll(async () => {
  t = await createTestApp({ RATE_LIMIT_MAX: "100000" }, undefined, { now: NOW, seed: { days: 45, customers: 40, seed: 11 } });
  staff = (await t.user("staff")).token;
  admin = (await t.user("admin")).token;
  customerToken = await signToken(SECRET, "usr_seed_c001", 3600, NOW.getTime());
}, 60_000);

const get = (path: string, token: string | undefined = staff) => t.req("GET", path, { token });
const amount = (m: { amount: number }) => m.amount;
async function allOrders(query = "") {
  const out: any[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = (await get(`/orders?limit=100&offset=${offset}${query}`)).body.orders;
    out.push(...page);
    if (page.length < 100) return out;
  }
}

describe("who may look", () => {
  it("staff and admins only", async () => {
    for (const path of ["kpis", "sales-trend", "promotions", "inventory-warnings", "customer-segments"]) {
      const url = `/admin/analytics/${path}`;
      expect((await t.req("GET", url)).status, `anon ${path}`).toBe(401);
      expect((await get(url, customerToken)).status, `customer ${path}`).toBe(403);
      expect((await get(url, staff)).status, `staff ${path}`).toBe(200);
      expect((await get(url, admin)).status, `admin ${path}`).toBe(200);
    }
  });
});

describe("sales trend agrees with the books", () => {
  it("May plus June is exactly the cash the books hold", async () => {
    const may = (await get("/admin/analytics/sales-trend?month=2026-05")).body;
    const june = (await get("/admin/analytics/sales-trend?month=2026-06")).body;
    const books = (await get("/admin/reconciliation")).body;
    expect(books.balanced).toBe(true);
    expect(amount(may.total) + amount(june.total)).toBe(books.cashInJournal);
  });

  it("has one entry per day, sums to its total, and the paid-order count matches the books", async () => {
    const may = (await get("/admin/analytics/sales-trend?month=2026-05")).body;
    const june = (await get("/admin/analytics/sales-trend?month=2026-06")).body;
    expect(may.days).toHaveLength(31);
    expect(june.days).toHaveLength(30);
    expect(june.days.reduce((s: number, d: any) => s + amount(d.net), 0)).toBe(amount(june.total));
    const books = (await get("/admin/reconciliation")).body;
    expect(may.orders + june.orders).toBe(books.orders.length); // every paid order has exactly one sale
  });

  it("defaults to the current month and links to its neighbours", async () => {
    const r = (await get("/admin/analytics/sales-trend")).body;
    expect(r).toMatchObject({ month: "2026-06", previousMonth: "2026-05", nextMonth: "2026-07" });
  });

  it("a month before the shop opened is all zeros, and the future is empty", async () => {
    for (const month of ["2026-01", "2027-01"]) {
      const r = (await get(`/admin/analytics/sales-trend?month=${month}`)).body;
      expect(amount(r.total)).toBe(0);
      expect(r.orders).toBe(0);
      expect(r.days.every((d: any) => amount(d.net) === 0)).toBe(true);
    }
  });

  it("rejects anything that is not a real month", async () => {
    for (const bad of ["2026-13", "2026-6", "June", "2026-06-01", "0000-01"]) {
      expect((await get(`/admin/analytics/sales-trend?month=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    }
    expect((await get("/admin/analytics/sales-trend?month=2026-06&extra=1")).status).toBe(400);
  });
});

describe("kpi cards", () => {
  it("monthly revenue is this month so far, compared with the same days last month", async () => {
    const k = (await get("/admin/analytics/kpis")).body;
    const june = (await get("/admin/analytics/sales-trend?month=2026-06")).body;
    const may = (await get("/admin/analytics/sales-trend?month=2026-05")).body;
    expect(amount(k.monthlyRevenue.amount)).toBe(amount(june.total));
    expect(amount(k.monthlyRevenue.previousMonthTotal)).toBe(amount(may.total));
    const prev = amount(k.monthlyRevenue.previousSamePeriod);
    expect(prev).toBeGreaterThan(0);
    expect(prev).toBeLessThan(amount(k.monthlyRevenue.previousMonthTotal));
    expect(k.monthlyRevenue.changePct).toBe(Math.round(((amount(k.monthlyRevenue.amount) - prev) / prev) * 1000) / 10);
  });

  it("counts match the catalog and the order list", async () => {
    const k = (await get("/admin/analytics/kpis")).body;
    expect(k.productsLive).toEqual({ value: 13, skus: 25 });
    const paid = await allOrders("&state=paid");
    expect(k.ordersAwaiting.count).toBe(paid.length);
    expect(paid.every((o) => o.state === "paid")).toBe(true);
    const today = (await allOrders()).filter((o) => o.history[0].at.startsWith("2026-06-17")).length;
    expect(k.ordersAwaiting.newToday).toBe(today);
    expect(k.updatedAt).toBe(NOW.toISOString());
  });

  it("the low-stock count is the number of warnings", async () => {
    const k = (await get("/admin/analytics/kpis")).body;
    const w = (await get("/admin/analytics/inventory-warnings?limit=50")).body;
    expect(k.lowStock.count).toBe(w.total);
    expect(k.lowStock.thresholdDays).toBe(14);
  });
});

describe("promotion performance", () => {
  it("over a window covering everything, it matches the books and the order list", async () => {
    const p = (await get("/admin/analytics/promotions?days=90")).body;
    const books = (await get("/admin/reconciliation")).body;
    const orders = await allOrders();
    expect(p.couponUsage.paidOrders).toBe(books.orders.length);
    expect(p.conversion.cartsCreated).toBe(orders.length);
    expect(p.conversion.cartsPaid).toBe(books.orders.length);
    expect(p.conversion.ratePct).toBe(Math.round((books.orders.length / orders.length) * 1000) / 10);
    expect(p.couponUsage.promoOrders).toBeGreaterThan(0);
    expect(p.couponUsage.promoOrders).toBeLessThanOrEqual(p.couponUsage.paidOrders);
  });

  it("rates are sane percentages and the average discount is a positive amount", async () => {
    const p = (await get("/admin/analytics/promotions?days=30")).body;
    for (const rate of [p.couponUsage.ratePct, p.conversion.ratePct]) {
      expect(rate).toBeGreaterThanOrEqual(0);
      expect(rate).toBeLessThanOrEqual(100);
    }
    expect(amount(p.avgDiscount.amount)).toBeGreaterThan(0);
    expect(amount(p.revenue.amount)).toBeGreaterThan(0);
  });

  it("a window before the shop opened has nothing, with null rates and changes", async () => {
    const early = await createTestApp({}, undefined, { now: NOW });
    const s = (await early.req("GET", "/admin/analytics/promotions", { token: (await early.user("staff")).token })).body;
    expect(s).toMatchObject({ days: 7, couponUsage: { ratePct: null, promoOrders: 0, paidOrders: 0 }, conversion: { ratePct: null, cartsCreated: 0 } });
    expect(amount(s.revenue.amount)).toBe(0);
  });

  it("rejects bad windows", async () => {
    for (const bad of ["0", "91", "abc", "-1", "1.5"]) expect((await get(`/admin/analytics/promotions?days=${bad}`)).status, bad).toBe(400);
  });
});

describe("inventory warnings", () => {
  it("lists what is running low, most urgent first, each with the figures to act on", async () => {
    const w = (await get("/admin/analytics/inventory-warnings")).body;
    expect(w).toMatchObject({ thresholdDays: 14, lookbackDays: 14, targetDays: 30 });
    expect(w.items.length).toBeGreaterThan(0);
    expect(w.items.length).toBeLessThanOrEqual(5);
    for (const i of w.items) {
      expect(i).toMatchObject({ sku: expect.any(String), label: expect.any(String), available: expect.any(Number), soldPerDay: expect.any(Number) });
      expect(i.available === 0 || i.daysOfCover < 14.05).toBe(true);
    }
    const covers = w.items.map((i: any) => (i.severity === "out" ? -1 : i.daysOfCover));
    expect([...covers].sort((a, b) => a - b)).toEqual(covers);
  });

  it("matches an independent calculation from the raw stock figures", async () => {
    const now = NOW;
    const rows = await t.services.analytics.stockPosition(now, { from: new Date(now.getTime() - 14 * 86_400_000), to: new Date(now.getTime() + 1) });
    const expected = stockWarnings(rows, { lookbackDays: 14, thresholdDays: 14, targetDays: 30 });
    const got = (await get("/admin/analytics/inventory-warnings?limit=50")).body;
    expect(got.total).toBe(expected.length);
    expect(got.items.map((i: any) => i.sku)).toEqual(expected.map((e) => e.sku));
  });

  it("a longer threshold finds more; the limit caps the list but not the total", async () => {
    const tight = (await get("/admin/analytics/inventory-warnings?thresholdDays=3&limit=50")).body;
    const wide = (await get("/admin/analytics/inventory-warnings?thresholdDays=120&limit=50")).body;
    expect(wide.total).toBeGreaterThan(tight.total);
    const capped = (await get("/admin/analytics/inventory-warnings?thresholdDays=120&limit=2")).body;
    expect(capped.items).toHaveLength(2);
    expect(capped.total).toBe(wide.total);
  });

  it("rejects nonsense parameters", async () => {
    for (const q of ["limit=0", "limit=51", "thresholdDays=0", "thresholdDays=400", "limit=abc"]) {
      expect((await get(`/admin/analytics/inventory-warnings?${q}`)).status, q).toBe(400);
    }
  });
});

describe("the full stock list and product list", () => {
  it("every live SKU is listed with its position, and the warnings are a subset", async () => {
    const stock = (await get("/admin/stock")).body;
    expect(stock.items).toHaveLength(25);
    const warnings = (await get("/admin/analytics/inventory-warnings?limit=50")).body;
    const flagged = stock.items.filter((i: any) => i.severity !== "ok").map((i: any) => i.sku).sort();
    expect(flagged).toEqual(warnings.items.map((i: any) => i.sku).sort());
    for (const i of stock.items) expect(i.available).toBe(Math.max(0, i.onHand - i.reserved));
    expect((await get("/admin/stock", customerToken)).status).toBe(403);
  });

  it("staff can list all products including deactivated ones; the public list hides them", async () => {
    const all = (await get("/admin/products?limit=100")).body.products;
    expect(all).toHaveLength(13);
    const first = all[0];
    await t.req("PATCH", `/products/${first.id}`, { token: staff, body: { active: false } });
    expect((await get("/admin/products?limit=100")).body.products.find((p: any) => p.id === first.id).active).toBe(false);
    expect((await t.req("GET", "/products?limit=100")).body.products.some((p: any) => p.id === first.id)).toBe(false);
    await t.req("PATCH", `/products/${first.id}`, { token: staff, body: { active: true } }); // put it back for the other tests
    expect((await get("/admin/products", customerToken)).status).toBe(403);
  });
});

describe("customer segments", () => {
  it("every customer is in exactly one group, and the groups agree with who actually paid", async () => {
    const r = (await get("/admin/analytics/customer-segments")).body;
    expect(r.total).toBe(40);
    expect(r.segments.map((s: any) => s.key)).toEqual(["none", "first", "repeat", "loyal"]);
    expect(r.segments.reduce((s: number, x: any) => s + x.count, 0)).toBe(40);

    const books = (await get("/admin/reconciliation")).body;
    const paidIds = new Set((await allOrders()).filter((o) => books.orders.some((b: any) => b.orderId === o.id)).map((o) => o.customerId));
    expect(r.segments[0].count).toBe(40 - paidIds.size); // "no purchase yet" is everyone who never paid
    expect(r.segments.reduce((s: number, x: any) => s + x.sharePct, 0)).toBeGreaterThan(99.5);
  });
});

describe("the order list for the dashboard", () => {
  it("filters by state, and tells staff whose order it is", async () => {
    const r = (await get("/orders?state=fulfilled&limit=5")).body;
    expect(r.orders).toHaveLength(5);
    expect(r.orders.every((o: any) => o.state === "fulfilled" && /@example\.test$/.test(o.customerEmail))).toBe(true);
  });

  it("a customer sees only their own, without anyone's email", async () => {
    const r = (await get("/orders?limit=100", customerToken)).body;
    expect(r.orders.length).toBeGreaterThan(0);
    expect(r.orders.every((o: any) => o.customerId === "usr_seed_c001" && !("customerEmail" in o))).toBe(true);
  });

  it("rejects a state that does not exist, and cannot be tricked into a query", async () => {
    expect((await get("/orders?state=bogus")).status).toBe(400);
    expect((await get(`/orders?state=${encodeURIComponent("paid' OR '1'='1")}`)).status).toBe(400);
  });

  it("pages without overlap", async () => {
    const a = (await get("/orders?limit=10&offset=0")).body.orders.map((o: any) => o.id);
    const b = (await get("/orders?limit=10&offset=10")).body.orders.map((o: any) => o.id);
    expect(a).toHaveLength(10);
    expect(a.filter((id: string) => b.includes(id))).toEqual([]);
  });
});
