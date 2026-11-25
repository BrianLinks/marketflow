import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ACTION_GROUPS, actionLabel, dayBoundary, detailLines, subjectHref } from "../src/lib/activity.js";

describe("labels for actions", () => {
  it("every action the server records has a plain label", () => {
    for (const a of ["price.change", "product.create", "product.update", "category.create", "promotion.create", "promotion.update", "promotion.pause", "promotion.resume", "promotion.delete", "pricing.update", "order.ship", "order.cancel", "order.return", "stock.receive", "purchase.create", "purchase.receive", "purchase.cancel", "supplier.message", "user.create"]) {
      const label = actionLabel(a);
      expect(label, a).not.toContain(".");
      expect(label[0], a).toBe(label[0]?.toUpperCase());
    }
    expect(actionLabel("price.change")).toBe("Price changed");
    expect(actionLabel("order.return")).toBe("Return processed");
  });
  it("an action this page has not heard of still reads sensibly", () => {
    expect(actionLabel("widget.re_balance")).toBe("Widget re balance");
    expect(actionLabel("")).toBe("");
  });
});

describe("the filter groups", () => {
  it("each group is a prefix ending in a dot, and none overlaps another", () => {
    const prefixes = ACTION_GROUPS.map((g) => g.prefix);
    expect(prefixes.every((p) => /^[a-z]+\.$/.test(p))).toBe(true);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(ACTION_GROUPS.map((g) => g.label).every((l) => l.length > 0)).toBe(true);
  });
  it("every action the labels know about belongs to exactly one group", () => {
    const actions = ["price.change", "product.create", "category.create", "promotion.delete", "pricing.update", "order.ship", "stock.receive", "purchase.cancel", "supplier.message", "user.create"];
    for (const a of actions) expect(ACTION_GROUPS.filter((g) => a.startsWith(g.prefix)), a).toHaveLength(1);
  });
});

describe("where an entry's subject lives", () => {
  it("links to the page that shows it, and to nothing when there is none", () => {
    expect(subjectHref("order", "ord_abc123")).toBe("#/orders/ord_abc123");
    expect(subjectHref("promotion", "promo_1")).toBe("#/promotions");
    expect(subjectHref("variant", "TEE-RED")).toBe("#/products");
    expect(subjectHref("product", "p1")).toBe("#/products");
    expect(subjectHref("purchase_order", "po_1")).toBe("#/inventory");
    expect(subjectHref("user", "u1")).toBeNull();
    expect(subjectHref("pricing", "settings")).toBeNull();
  });
  it("an id with odd characters cannot break out of the address", () => {
    const href = subjectHref("order", 'x"/><script>#/../evil');
    expect(href).toBe("#/orders/x%22%2F%3E%3Cscript%3E%23%2F..%2Fevil");
    expect(href).not.toMatch(/[<>"\s]/);
  });
  it("property: an order link always stays inside the orders address", () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 40 }), (id) => {
      const href = subjectHref("order", id) as string;
      expect(href.startsWith("#/orders/")).toBe(true);
      expect(href.slice("#/orders/".length)).not.toMatch(/[/#?\s<>"]/); // nothing that could end the address or break out of the attribute (an apostrophe is harmless here)
      expect(decodeURIComponent(href.slice("#/orders/".length))).toBe(id);
    }));
  });
});

describe("day boundaries for the date boxes", () => {
  it("'from' is the start of the day and 'to' includes the whole day", () => {
    expect(dayBoundary("2026-06-17", "from")).toBe("2026-06-17T00:00:00.000Z");
    expect(dayBoundary("2026-06-17", "to")).toBe("2026-06-18T00:00:00.000Z");
    expect(dayBoundary("2026-12-31", "to")).toBe("2027-01-01T00:00:00.000Z");
  });
  it.each(["", "2026-02-30", "2026-13-01", "17/06/2026", "2026-6-1", "tomorrow"])("rejects %j", (text) => {
    expect(dayBoundary(text, "from")).toBeNull();
  });
});

describe("details", () => {
  it("one line per detail, readable", () => {
    expect(detailLines({ sku: "TEE-RED", from: 1800, to: 2000, note: null, refund: { amount: 500, currency: "USD" } })).toEqual([
      ["sku", "TEE-RED"], ["from", "1800"], ["to", "2000"], ["note", "none"], ["refund", '{"amount":500,"currency":"USD"}'],
    ]);
    expect(detailLines({})).toEqual([]);
  });
});
