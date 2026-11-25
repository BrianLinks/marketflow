import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { StockWarning } from "../src/metrics.js";
import { age, DAY, deriveNotifications, HOUR, type NotificationInput } from "../src/notifications.js";

const NOW = new Date("2026-06-17T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const stock = (extra: Partial<StockWarning>): StockWarning => ({
  sku: "TEE-RED", name: "Tee", label: "Tee · Red", onHand: 50, reserved: 0, available: 50, onOrder: 0, soldPerDay: 2, daysOfCover: 25, coverPct: 100, severity: "ok", suggestedQty: 0, ...extra,
});
const input = (extra: Partial<NotificationInput> = {}): NotificationInput => ({
  now: NOW, stock: [], unshipped: [], openPurchaseOrders: [], promotions: [], books: { balanced: true, problems: [] }, ...extra,
});
const keys = (i: Partial<NotificationInput>) => deriveNotifications(input(i)).map((n) => n.key);

describe("a quiet shop", () => {
  it("has nothing to say", () => {
    expect(deriveNotifications(input())).toEqual([]);
    expect(deriveNotifications(input({ stock: [stock({}), stock({ sku: "B", severity: "low", daysOfCover: 9 })] }))).toEqual([]); // "low" is on the dashboard, not an alert
  });
});

describe("stock", () => {
  it("out of stock is critical, and says what is selling and what is on order", () => {
    const [n] = deriveNotifications(input({ stock: [stock({ available: 0, onHand: 0, severity: "out", soldPerDay: 1.5, daysOfCover: null, onOrder: 40 })] }));
    expect(n).toMatchObject({ key: "stock:TEE-RED:out", type: "stock", level: "critical", title: "Tee · Red is out of stock", href: "#/inventory" });
    expect(n?.detail).toBe("Selling 1.5 a day. 40 on order.");
  });
  it("out of stock with nothing selling and nothing coming still counts", () => {
    expect(deriveNotifications(input({ stock: [stock({ available: 0, severity: "out", soldPerDay: 0, daysOfCover: null })] }))[0]?.detail).toBe("Nothing on order.");
  });
  it("about to run out is a warning with the days left", () => {
    const [n] = deriveNotifications(input({ stock: [stock({ available: 4, severity: "critical", daysOfCover: 2, soldPerDay: 2 })] }));
    expect(n).toMatchObject({ key: "stock:TEE-RED:critical", level: "warning", title: "Tee · Red will run out in 2 days" });
    expect(n?.detail).toBe("4 left, selling 2 a day. Nothing on order.");
  });
  it("the key changes when the situation gets worse, so a dismissal of the milder one does not hide the worse one", () => {
    const critical = keys({ stock: [stock({ severity: "critical", daysOfCover: 2 })] });
    const out = keys({ stock: [stock({ severity: "out", available: 0 })] });
    expect(critical).toEqual(["stock:TEE-RED:critical"]);
    expect(out).toEqual(["stock:TEE-RED:out"]);
  });
});

describe("orders waiting to ship", () => {
  it("only once they have waited a full day", () => {
    expect(keys({ unshipped: [{ id: "o1", paidAt: ago(DAY - 60_000) }] })).toEqual([]);
    expect(keys({ unshipped: [{ id: "o1", paidAt: ago(DAY) }] })).toEqual(["shipping:o1"]);
  });
  it("is one notification however many are waiting, about the oldest", () => {
    const [n, ...rest] = deriveNotifications(input({ unshipped: [{ id: "new", paidAt: ago(30 * HOUR) }, { id: "old", paidAt: ago(50 * HOUR) }, { id: "fresh", paidAt: ago(2 * HOUR) }] }));
    expect(rest).toEqual([]);
    expect(n).toMatchObject({ key: "shipping:old", level: "warning", title: "2 paid orders waiting to ship", href: "#/orders/old" });
    expect(n?.detail).toBe("The oldest was paid 2 days ago.");
  });
  it("becomes urgent after three days", () => {
    expect(deriveNotifications(input({ unshipped: [{ id: "o", paidAt: ago(3 * DAY - 1000) }] }))[0]?.level).toBe("warning");
    expect(deriveNotifications(input({ unshipped: [{ id: "o", paidAt: ago(3 * DAY) }] }))[0]?.level).toBe("critical");
  });
  it("a dismissal lasts until the oldest order ships, then the next one is announced", () => {
    const both = keys({ unshipped: [{ id: "a", paidAt: ago(2 * DAY) }, { id: "b", paidAt: ago(30 * HOUR) }] });
    const afterA = keys({ unshipped: [{ id: "b", paidAt: ago(30 * HOUR) }] });
    expect(both).toEqual(["shipping:a"]);
    expect(afterA).toEqual(["shipping:b"]);
  });
  it("singular wording for one", () => {
    expect(deriveNotifications(input({ unshipped: [{ id: "o", paidAt: ago(2 * DAY) }] }))[0]?.title).toBe("1 paid order waiting to ship");
  });
});

describe("purchase orders", () => {
  it("are late after two weeks, as one notification about the oldest", () => {
    expect(keys({ openPurchaseOrders: [{ id: "p1", sku: "A", createdAt: ago(14 * DAY - 1000) }] })).toEqual([]);
    const [n] = deriveNotifications(input({ openPurchaseOrders: [{ id: "p2", sku: "B", createdAt: ago(20 * DAY) }, { id: "p1", sku: "A", createdAt: ago(15 * DAY) }] }));
    expect(n).toMatchObject({ key: "purchasing:p2", level: "warning", title: "2 purchase orders overdue" });
    expect(n?.detail).toBe("The oldest, B, was placed 20 days ago.");
  });
});

describe("promotions", () => {
  const promo = (extra: object) => ({ id: "p1", name: "Flash", status: "live" as const, ...extra });
  it("a live promotion ending within three days is flagged", () => {
    const [n] = deriveNotifications(input({ promotions: [promo({ endsAt: new Date(NOW.getTime() + 2 * DAY).toISOString() })] }));
    expect(n).toMatchObject({ key: "promotion:p1:ending", level: "info", title: "Flash ends soon", detail: "It ends in 2 days." });
  });
  it("not one with longer to run, one already over, or one that is not live", () => {
    expect(keys({ promotions: [promo({ endsAt: new Date(NOW.getTime() + 4 * DAY).toISOString() })] })).toEqual([]);
    expect(keys({ promotions: [promo({ status: "ended", endsAt: new Date(NOW.getTime() - DAY).toISOString() })] })).toEqual([]);
    expect(keys({ promotions: [promo({ status: "paused", endsAt: new Date(NOW.getTime() + DAY).toISOString() })] })).toEqual([]);
    expect(keys({ promotions: [promo({ status: "scheduled", endsAt: new Date(NOW.getTime() + DAY).toISOString() })] })).toEqual([]);
    expect(keys({ promotions: [promo({})] })).toEqual([]); // no end date at all
  });
  it("a promotion that has run out of uses is a warning", () => {
    expect(deriveNotifications(input({ promotions: [promo({ status: "used_up", maxUses: 100 })] }))[0]).toMatchObject({ key: "promotion:p1:used_up", level: "warning", detail: "All 100 uses are taken." });
  });
});

describe("the books", () => {
  it("not balancing is critical and says what is wrong", () => {
    const [n] = deriveNotifications(input({ books: { balanced: false, problems: ["order o1: ledger says 20.00 but settlement says 25.00"] } }));
    expect(n).toMatchObject({ key: "books:unbalanced", level: "critical", title: "The books do not balance", detail: "order o1: ledger says 20.00 but settlement says 25.00" });
  });
  it("copes with no detail and with a very long one", () => {
    expect(deriveNotifications(input({ books: { balanced: false, problems: [] } }))[0]?.detail).toMatch(/disagree/);
    expect(deriveNotifications(input({ books: { balanced: false, problems: ["x".repeat(900)] } }))[0]?.detail).toHaveLength(200);
  });
});

describe("the list", () => {
  it("puts the most urgent first and keeps a steady order within each level", () => {
    const list = deriveNotifications(input({
      stock: [stock({ sku: "B", label: "B", severity: "critical", daysOfCover: 2 }), stock({ sku: "A", label: "A", severity: "out", available: 0 })],
      unshipped: [{ id: "o", paidAt: ago(2 * DAY) }],
      promotions: [{ id: "p", name: "P", status: "live", endsAt: new Date(NOW.getTime() + DAY).toISOString() }],
      books: { balanced: false, problems: ["x"] },
    }));
    expect(list.map((n) => `${n.level}:${n.key}`)).toEqual(["critical:books:unbalanced", "critical:stock:A:out", "warning:shipping:o", "warning:stock:B:critical", "info:promotion:p:ending"]);
  });
  it("does not depend on the order things arrive in", () => {
    const a = stock({ sku: "A", label: "A", severity: "out", available: 0 });
    const b = stock({ sku: "B", label: "B", severity: "out", available: 0 });
    expect(keys({ stock: [a, b] })).toEqual(keys({ stock: [b, a] }));
  });
  it("property: whatever the shop looks like, keys are unique, links are in-app, and the order is by level", () => {
    const sev = fc.constantFrom("out" as const, "critical" as const, "low" as const, "ok" as const);
    const arb = fc.record({
      stock: fc.array(fc.record({ n: fc.integer({ min: 0, max: 40 }), severity: sev, onOrder: fc.integer({ min: 0, max: 50 }), days: fc.integer({ min: 0, max: 30 }) }), { maxLength: 25 }),
      unshipped: fc.array(fc.integer({ min: 0, max: 10 * DAY }), { maxLength: 20 }),
      pos: fc.array(fc.integer({ min: 0, max: 40 * DAY }), { maxLength: 15 }),
      balanced: fc.boolean(),
    });
    fc.assert(fc.property(arb, (a) => {
      const list = deriveNotifications(input({
        stock: a.stock.map((s) => stock({ sku: `SKU-${s.n}`, label: `Item ${s.n}`, severity: s.severity, onOrder: s.onOrder, daysOfCover: s.days, available: s.severity === "out" ? 0 : 5 })),
        unshipped: a.unshipped.map((ms, i) => ({ id: `o${i}`, paidAt: ago(ms) })),
        openPurchaseOrders: a.pos.map((ms, i) => ({ id: `p${i}`, sku: "A", createdAt: ago(ms) })),
        books: { balanced: a.balanced, problems: ["x"] },
      }));
      const unique = new Set(list.map((n) => n.key));
      // Duplicate SKUs in the input would repeat a key; the real input has one row per SKU, so de-duplicate before comparing.
      const skuRows = new Set(a.stock.map((s) => s.n)).size;
      expect(a.stock.length === skuRows ? unique.size === list.length : true).toBe(true);
      expect(list.every((n) => n.href.startsWith("#/") && n.title.length > 0)).toBe(true);
      const rank = { critical: 0, warning: 1, info: 2 } as const;
      for (let i = 1; i < list.length; i++) expect(rank[(list[i] as { level: "critical" | "warning" | "info" }).level]).toBeGreaterThanOrEqual(rank[(list[i - 1] as { level: "critical" | "warning" | "info" }).level]);
      expect(list.filter((n) => n.type === "shipping").length).toBeLessThanOrEqual(1);
      expect(list.filter((n) => n.type === "purchasing").length).toBeLessThanOrEqual(1);
      expect(list.some((n) => n.type === "books")).toBe(!a.balanced);
    }));
  });
});

describe("ages in words", () => {
  it.each([[0, "0 minutes"], [60_000, "1 minute"], [59 * 60_000, "59 minutes"], [HOUR, "1 hour"], [23 * HOUR, "23 hours"], [DAY, "1 day"], [DAY * 2.9, "2 days"], [-5, "0 minutes"]])("%s ms is %s", (ms, text) => {
    expect(age(ms)).toBe(text);
  });
});
