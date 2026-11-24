import { beforeAll, describe, expect, it } from "vitest";
import { signToken } from "../src/auth/tokens.js";
import { createTestApp, SECRET, type TestApp } from "./helpers.js";

const NOW = new Date("2026-06-17T12:00:00Z");
let t: TestApp;
let staff: string;
let customerToken: string;

beforeAll(async () => {
  t = await createTestApp({ RATE_LIMIT_MAX: "100000" }, undefined, { now: NOW, seed: { days: 45, customers: 40, seed: 11 } });
  staff = (await t.user("staff")).token;
  customerToken = await signToken(SECRET, "usr_seed_c001", 3600, NOW.getTime());
}, 60_000);

const get = (path: string, token: string | undefined = staff) => t.req("GET", path, { token });
async function allCustomers(query = "") {
  const out: any[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = (await get(`/admin/customers?limit=100&offset=${offset}${query}`)).body;
    out.push(...page.customers);
    if (page.customers.length < 100) return out;
  }
}

describe("who may look", () => {
  it("staff and admins only", async () => {
    for (const path of ["/admin/customers", "/admin/customers/usr_seed_c001"]) {
      expect((await t.req("GET", path)).status, `anon ${path}`).toBe(401);
      expect((await get(path, customerToken)).status, `customer ${path}`).toBe(403);
      expect((await get(path, staff)).status, `staff ${path}`).toBe(200);
      expect((await get(path, (await t.user("admin")).token)).status, `admin ${path}`).toBe(200);
    }
  });
});

describe("the customer list agrees with the books", () => {
  it("every customer is listed once, with their email and signup date", async () => {
    const all = await allCustomers();
    expect(all).toHaveLength(40);
    expect(new Set(all.map((c) => c.id)).size).toBe(40);
    expect(all.every((c) => /^customer\d{3}@example\.test$/.test(c.email) && !Number.isNaN(Date.parse(c.joinedAt)))).toBe(true);
    expect((await get("/admin/customers?limit=5")).body).toMatchObject({ total: 40, limit: 5, offset: 0 });
  });

  it("what customers spent adds up to exactly the cash the books hold, and orders paid to the books' sales", async () => {
    const all = await allCustomers();
    const books = (await get("/admin/reconciliation")).body;
    expect(books.balanced).toBe(true);
    expect(all.reduce((s, c) => s + c.spend.amount, 0)).toBe(books.cashInJournal);
    expect(all.reduce((s, c) => s + c.paidOrders, 0)).toBe(books.orders.length);
  });

  it("each customer's spend equals what they paid minus what was refunded, order by order", async () => {
    // Gather every order once, grouped by customer.
    const byCustomer = new Map<string, any[]>();
    for (let offset = 0; ; offset += 100) {
      const page = (await get(`/orders?limit=100&offset=${offset}`)).body.orders as any[];
      for (const o of page) byCustomer.set(o.customerId, [...(byCustomer.get(o.customerId) ?? []), o]);
      if (page.length < 100) break;
    }
    const net = async (customerId: string) => {
      let sum = 0;
      for (const o of byCustomer.get(customerId) ?? []) {
        const r = await get(`/orders/${o.id}/refunds`);
        if (r.status === 200) sum += r.body.captured.amount - r.body.refunded.amount; // orders that never paid have nothing to add
      }
      return sum;
    };
    // The biggest spenders, plus someone who got a refund, plus someone who has never paid.
    const top = (await get("/admin/customers?sort=spend&limit=3")).body.customers as any[];
    const refunded = await (async () => {
      for (const [customerId, orders] of byCustomer) {
        for (const o of orders.filter((x) => ["fulfilled", "returned", "cancelled"].includes(x.state))) {
          const r = await get(`/orders/${o.id}/refunds`);
          if (r.status === 200 && r.body.refunded.amount > 0) return customerId;
        }
      }
      return undefined;
    })();
    expect(refunded, "the seeded shop should include a refund").toBeDefined();
    const none = (await get("/admin/customers?segment=none&limit=1")).body.customers[0];
    const sample = new Set([...top.map((c) => c.id), refunded as string, none.id]);
    for (const id of sample) {
      const detail = (await get(`/admin/customers/${id}`)).body;
      expect(detail.customer.spend.amount, id).toBe(await net(id));
    }
  }, 30_000);

  it("the segment filter agrees with the dashboard's Customer Segments card", async () => {
    const card = (await get("/admin/analytics/customer-segments")).body;
    for (const s of card.segments) {
      const list = (await get(`/admin/customers?segment=${s.key}&limit=1`)).body;
      expect(list.total, s.key).toBe(s.count);
    }
    const loyal = await allCustomers("&segment=loyal");
    expect(loyal.every((c) => c.paidOrders >= 4 && c.segment === "loyal")).toBe(true);
    const none = await allCustomers("&segment=none");
    expect(none.every((c) => c.paidOrders === 0 && c.lastPaidAt === null && c.spend.amount === 0)).toBe(true);
  });

  it("each customer carries their own segment name", async () => {
    const all = await allCustomers();
    const by = (n: number) => (n === 0 ? "none" : n === 1 ? "first" : n <= 3 ? "repeat" : "loyal");
    expect(all.every((c) => c.segment === by(c.paidOrders))).toBe(true);
  });
});

describe("searching, sorting and paging", () => {
  it("searches by part of an email, ignoring case", async () => {
    const r = (await get("/admin/customers?search=CUSTOMER00")).body;
    expect(r.total).toBe(9); // customer001 to customer009
    expect((await get("/admin/customers?search=customer040")).body.customers.map((c: any) => c.email)).toEqual(["customer040@example.test"]);
  });

  it("treats wildcard characters and quotes as plain text", async () => {
    for (const bad of ["%", "_", "c%", "' OR 1=1 --", "\\"]) {
      const r = await get(`/admin/customers?search=${encodeURIComponent(bad)}`);
      expect(r.status, bad).toBe(200);
      expect(r.body.total, bad).toBe(0);
    }
    expect((await get("/admin/customers")).body.total).toBe(40);
  });

  it("sorts by spend, orders and name", async () => {
    const spend = (await get("/admin/customers?sort=spend&limit=100")).body.customers.map((c: any) => c.spend.amount);
    expect([...spend].sort((a, b) => b - a)).toEqual(spend);
    const orders = (await get("/admin/customers?sort=orders&limit=100")).body.customers.map((c: any) => c.paidOrders);
    expect([...orders].sort((a, b) => b - a)).toEqual(orders);
    const names = (await get("/admin/customers?sort=name&limit=100")).body.customers.map((c: any) => c.email);
    expect([...names].sort()).toEqual(names);
  });

  it("pages without overlap and reports the same total throughout", async () => {
    const a = (await get("/admin/customers?sort=name&limit=15&offset=0")).body;
    const b = (await get("/admin/customers?sort=name&limit=15&offset=15")).body;
    expect(a.customers).toHaveLength(15);
    expect(b.total).toBe(a.total);
    expect(a.customers.filter((c: any) => b.customers.some((d: any) => d.id === c.id))).toEqual([]);
  });

  it("rejects bad parameters", async () => {
    for (const q of ["sort=money", "segment=vip", "limit=0", "limit=101", "limit=abc", "offset=-1", "search=" + "x".repeat(101), "bogus=1"]) {
      expect((await get(`/admin/customers?${q}`)).status, q).toBe(400);
    }
  });
});

describe("one customer", () => {
  it("shows their orders newest first, and says when the list was cut short", async () => {
    const top = (await get("/admin/customers?sort=orders&limit=1")).body.customers[0];
    const detail = (await get(`/admin/customers/${top.id}`)).body;
    expect(detail.customer).toMatchObject({ id: top.id, email: top.email, paidOrders: top.paidOrders });
    expect(detail.orders[0]).toMatchObject({ state: expect.any(String), payable: { currency: "USD" }, items: expect.any(Number) });
    expect(top.paidOrders).toBeGreaterThan(50); // a very regular customer: more orders than one page shows
    expect(detail.orders).toHaveLength(50);
    expect(detail.moreOrders).toBe(true);
    const dates = detail.orders.map((o: any) => o.placedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
    // and it is the customer's newest orders, as the order list sees them
    const newest = (await get("/orders?limit=100")).body.orders.filter((o: any) => o.customerId === top.id).map((o: any) => o.id);
    expect(detail.orders.map((o: any) => o.id).slice(0, newest.length)).toEqual(newest);
  });

  it("a customer with few orders gets them all, with nothing cut short", async () => {
    const few = (await get("/admin/customers?segment=first&limit=1")).body.customers[0];
    const detail = (await get(`/admin/customers/${few.id}`)).body;
    expect(detail.moreOrders).toBe(false);
    expect(detail.orders.length).toBeGreaterThanOrEqual(1);
  });

  it("is not found for staff accounts, unknown ids, and malformed ids", async () => {
    expect((await get("/admin/customers/usr_seed_staff")).status).toBe(404); // a staff account is not a customer
    expect((await get("/admin/customers/nobody")).status).toBe(404);
    expect((await get("/admin/customers/bad%20id")).status).toBe(400);
  });
});
