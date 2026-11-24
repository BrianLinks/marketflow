import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

let t: TestApp;
let staff: { id: string; token: string };
let other: { id: string; token: string };
let customer: { token: string };

beforeEach(async () => {
  t = await createTestApp();
  staff = await t.user("staff");
  other = await t.user("staff", "other");
  customer = await t.user("customer");
  await seedCatalog(t, staff.token, 10);
});

const makePo = (who: { token: string } = staff, body: object = { sku: "TEE-RED", qty: 7 }, k = key("po")) => t.req("POST", "/admin/purchase-orders", { token: who.token, key: k, body });
const stock = async (sku = "TEE-RED") => (await t.req("GET", `/inventory/${sku}`, { token: staff.token })).body;

describe("purchase orders", () => {
  it("staff record stock that is on its way", async () => {
    const r = await makePo();
    expect(r).toMatchObject({ status: 201 });
    expect(r.body).toMatchObject({ sku: "TEE-RED", qty: 7, status: "ordered", createdBy: staff.id, receivedAt: null });
    expect((await stock()).onHand).toBe(10); // nothing arrives until it is received
  });

  it("repeating a request returns the same purchase order; the key cannot be reused for another", async () => {
    const k = key("po");
    const first = await makePo(staff, { sku: "TEE-RED", qty: 7 }, k);
    const again = await makePo(staff, { sku: "TEE-RED", qty: 7 }, k);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect((await t.req("GET", "/admin/purchase-orders", { token: staff.token })).body.purchaseOrders).toHaveLength(1);
    expect((await makePo(staff, { sku: "TEE-RED", qty: 8 }, k)).body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("two staff members choosing the same key never collide", async () => {
    const k = "same-key-for-both";
    const a = await makePo(staff, { sku: "TEE-RED", qty: 1 }, k);
    const b = await makePo(other, { sku: "TEE-RED", qty: 1 }, k);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).not.toBe(b.body.id);
  });

  it("validates input and refuses unknown products", async () => {
    for (const bad of [{ sku: "TEE-RED", qty: 0 }, { sku: "TEE-RED", qty: 1.5 }, { sku: "TEE-RED", qty: 2_000_000 }, { sku: "TEE-RED", qty: 1, price: 1 }, { sku: "bad sku", qty: 1 }]) {
      expect((await makePo(staff, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await makePo(staff, { sku: "GHOST-1", qty: 1 })).status).toBe(404);
    expect((await t.req("POST", "/admin/purchase-orders", { token: staff.token, body: { sku: "TEE-RED", qty: 1 } })).status).toBe(400); // no idempotency key
  });

  it("customers and anonymous callers are refused", async () => {
    expect((await makePo(customer)).status).toBe(403);
    expect((await t.req("POST", "/admin/purchase-orders", { key: key("po"), body: { sku: "TEE-RED", qty: 1 } })).status).toBe(401);
    expect((await t.req("GET", "/admin/purchase-orders", { token: customer.token })).status).toBe(403);
  });

  it("receiving adds the stock exactly once, however often or however simultaneously it is repeated", async () => {
    const po = (await makePo()).body;
    const results = await Promise.all(Array.from({ length: 5 }, () => t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token })));
    expect(results.every((r) => r.status === 200 && r.body.status === "received")).toBe(true);
    await t.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: staff.token });
    expect((await stock()).onHand).toBe(17);
  });

  it("a received order cannot be cancelled, and a cancelled one cannot be received", async () => {
    const a = (await makePo()).body;
    await t.req("POST", `/admin/purchase-orders/${a.id}/receive`, { token: staff.token });
    expect((await t.req("POST", `/admin/purchase-orders/${a.id}/cancel`, { token: staff.token })).status).toBe(409);
    const b = (await makePo(staff, { sku: "TEE-BLUE", qty: 3 })).body;
    expect((await t.req("POST", `/admin/purchase-orders/${b.id}/cancel`, { token: staff.token })).body.status).toBe("cancelled");
    expect((await t.req("POST", `/admin/purchase-orders/${b.id}/receive`, { token: staff.token })).status).toBe(409);
    expect((await stock("TEE-BLUE")).onHand).toBe(10);
  });

  it("unknown or malformed ids are not found or rejected", async () => {
    expect((await t.req("POST", "/admin/purchase-orders/po_nope/receive", { token: staff.token })).status).toBe(404);
    expect((await t.req("POST", "/admin/purchase-orders/po_nope/cancel", { token: staff.token })).status).toBe(404);
    expect((await t.req("POST", `/admin/purchase-orders/${"x".repeat(70)}/receive`, { token: staff.token })).status).toBe(400);
  });

  it("lists newest first, filtered by status, with paging", async () => {
    const a = (await makePo(staff, { sku: "TEE-RED", qty: 1 })).body;
    const b = (await makePo(staff, { sku: "TEE-RED", qty: 2 })).body;
    await t.req("POST", `/admin/purchase-orders/${a.id}/receive`, { token: staff.token });
    const ids = (q: string) => t.req("GET", `/admin/purchase-orders${q}`, { token: staff.token }).then((r) => r.body.purchaseOrders.map((p: any) => p.id));
    expect(await ids("")).toEqual([b.id, a.id]);
    expect(await ids("?status=ordered")).toEqual([b.id]);
    expect(await ids("?status=received")).toEqual([a.id]);
    expect(await ids("?limit=1&offset=1")).toEqual([a.id]);
    expect((await t.req("GET", "/admin/purchase-orders?status=lost", { token: staff.token })).status).toBe(400);
  });

  it("an out-of-stock item shows what is on order, and stops being a warning once it arrives", async () => {
    const empty = await createTestApp();
    const s = await empty.user("staff");
    await seedCatalog(empty, s.token, 0); // two SKUs, no stock
    const warn = async () => (await empty.req("GET", "/admin/analytics/inventory-warnings?limit=50", { token: s.token })).body;
    const before = (await warn()).items.find((i: any) => i.sku === "TEE-RED");
    expect(before).toMatchObject({ severity: "out", onOrder: 0 });
    const po = (await empty.req("POST", "/admin/purchase-orders", { token: s.token, key: key("po"), body: { sku: "TEE-RED", qty: 7 } })).body;
    expect((await warn()).items.find((i: any) => i.sku === "TEE-RED")).toMatchObject({ severity: "out", onOrder: 7 });
    await empty.req("POST", `/admin/purchase-orders/${po.id}/receive`, { token: s.token });
    expect((await warn()).items.find((i: any) => i.sku === "TEE-RED")).toBeUndefined();
  });
});

describe("supplier messages", () => {
  it("drafts a restock request from the live figures and keeps it in the outbox; nothing is emailed", async () => {
    const r = await t.req("POST", "/admin/supplier-messages", { token: staff.token, key: key("msg"), body: { sku: "TEE-RED", recipient: "Acme Textiles", note: "Rush if you can." } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: "restock-request", recipient: "Acme Textiles", subject: "Restock request: Tee" });
    expect(r.body.body).toContain("TEE-RED");
    expect(r.body.body).toContain("Stock on hand: 10");
    expect(r.body.body).toContain("Rush if you can.");
    expect((await t.req("GET", "/admin/outbox", { token: staff.token })).body.messages.map((m: any) => m.id)).toEqual([r.body.id]);
  });

  it("repeating the request does not create a second message", async () => {
    const k = key("msg");
    const a = await t.req("POST", "/admin/supplier-messages", { token: staff.token, key: k, body: { sku: "TEE-RED" } });
    const b = await t.req("POST", "/admin/supplier-messages", { token: staff.token, key: k, body: { sku: "TEE-RED" } });
    expect(b.status).toBe(200);
    expect(b.body.id).toBe(a.body.id);
    expect(a.body.recipient).toBe("Supplier");
    expect((await t.req("GET", "/admin/outbox", { token: staff.token })).body.messages).toHaveLength(1);
  });

  it("validates, requires staff, and rejects unknown products", async () => {
    const post = (who: { token: string } | undefined, body: object) => t.req("POST", "/admin/supplier-messages", { token: who?.token, key: key("msg"), body });
    expect((await post(staff, { sku: "GHOST-1" })).status).toBe(404);
    expect((await post(staff, { sku: "TEE-RED", note: "x".repeat(501) })).status).toBe(400);
    expect((await post(staff, { sku: "TEE-RED", to: "someone@example.com" })).status).toBe(400); // no way to redirect it
    expect((await post(customer, { sku: "TEE-RED" })).status).toBe(403);
    expect((await post(undefined, { sku: "TEE-RED" })).status).toBe(401);
    expect((await t.req("GET", "/admin/outbox", { token: customer.token })).status).toBe(403);
  });
});
