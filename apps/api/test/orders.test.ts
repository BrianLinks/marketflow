import { beforeEach, describe, expect, it } from "vitest";
import { createTestApp, key, seedCatalog, type TestApp } from "./helpers.js";

const CHECKOUT = { region: "KE", shippingMethodId: "standard" };

let t: TestApp;
let staff: { id: string; token: string };
let alice: { id: string; token: string };
let bob: { id: string; token: string };

beforeEach(async () => {
  t = await createTestApp();
  staff = await t.user("staff");
  alice = await t.user("customer", "alice");
  bob = await t.user("customer", "bob");
  await seedCatalog(t, staff.token, 10);
});

const newCart = async (token: string) => (await t.req("POST", "/orders", { token, key: key("cart") })).body.id as string;
const add = (token: string, id: string, sku: string, qty: number) =>
  t.req("POST", `/orders/${id}/items`, { token, key: key("add"), body: { sku, qty } });
const readyToPay = async (token: string, sku = "TEE-RED", qty = 3) => {
  const id = await newCart(token);
  await add(token, id, sku, qty);
  await t.req("POST", `/orders/${id}/checkout`, { token, key: key("co"), body: CHECKOUT });
  return id;
};

describe("the happy path", () => {
  it("cart -> checkout -> pay -> fulfil, with stock tracking each step", async () => {
    const id = await newCart(alice.token);
    const added = await add(alice.token, id, "TEE-RED", 3);
    expect(added.body.subtotal).toEqual({ amount: 3000, currency: "USD" });
    expect(added.body.customerId).toBe(alice.id);

    const co = await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("co"), body: CHECKOUT });
    expect(co.body.state).toBe("reserved");
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body).toMatchObject({ onHand: 10, reserved: 3, available: 7 });

    const paid = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect(paid.body).toMatchObject({ state: "paid", paidAmount: { amount: 3000, currency: "USD" } });

    expect((await t.req("POST", `/orders/${id}/fulfill`, { token: alice.token, key: key("ful") })).status).toBe(403);
    const done = await t.req("POST", `/orders/${id}/fulfill`, { token: staff.token, key: key("ful") });
    expect(done.body.state).toBe("fulfilled");
    expect(done.body.history.map((h: { to: string }) => h.to)).toEqual(["cart", "reserved", "paid", "fulfilled"]);
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body).toMatchObject({ onHand: 7, reserved: 0 });
  });

  it("cancelling a reserved order gives the stock back", async () => {
    const id = await readyToPay(alice.token);
    const r = await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("x") });
    expect(r.body.state).toBe("cancelled");
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body.available).toBe(10);
  });

  it("cancelling a paid order records the refund owed", async () => {
    const id = await readyToPay(alice.token, "TEE-BLUE", 2);
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    const r = await t.req("POST", `/orders/${id}/cancel`, { token: alice.token, key: key("x") });
    expect(r.body.refundDue).toEqual({ amount: 5000, currency: "USD" });
  });
});

describe("ownership", () => {
  it("one customer cannot read, change or cancel another customer's order", async () => {
    const id = await readyToPay(alice.token);
    const probes = [
      t.req("GET", `/orders/${id}`, { token: bob.token }),
      t.req("POST", `/orders/${id}/items`, { token: bob.token, key: key("a"), body: { sku: "TEE-RED", qty: 1 } }),
      t.req("DELETE", `/orders/${id}/items/TEE-RED`, { token: bob.token, key: key("d") }),
      t.req("POST", `/orders/${id}/checkout`, { token: bob.token, key: key("c"), body: CHECKOUT }),
      t.req("POST", `/orders/${id}/pay`, { token: bob.token, key: key("p") }),
      t.req("POST", `/orders/${id}/cancel`, { token: bob.token, key: key("x") }),
    ];
    for (const r of await Promise.all(probes)) {
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe("NOT_FOUND");
    }
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.state).toBe("reserved"); // untouched
  });

  it("answers identically for someone else's order and one that does not exist", async () => {
    const id = await newCart(alice.token);
    const theirs = await t.req("GET", `/orders/${id}`, { token: bob.token });
    const missing = await t.req("GET", "/orders/ord_doesnotexist", { token: bob.token });
    expect(theirs).toMatchObject({ status: 404 });
    expect(theirs.body).toEqual(missing.body);
  });

  it("anonymous callers get nothing", async () => {
    const id = await newCart(alice.token);
    expect((await t.req("GET", `/orders/${id}`)).status).toBe(401);
    expect((await t.req("GET", "/orders")).status).toBe(401);
  });

  it("staff see whose order it is; the customer's own view carries no email field", async () => {
    const id = await newCart(alice.token);
    const asStaff = (await t.req("GET", `/orders/${id}`, { token: staff.token })).body;
    expect(asStaff.customerEmail).toMatch(/^alice\d+@example\.com$/);
    const asOwner = (await t.req("GET", `/orders/${id}`, { token: alice.token })).body;
    expect("customerEmail" in asOwner).toBe(false);
  });

  it("staff can see any order; customers list only their own", async () => {
    const a = await newCart(alice.token);
    const b = await newCart(bob.token);
    expect((await t.req("GET", `/orders/${a}`, { token: staff.token })).status).toBe(200);
    expect((await t.req("GET", "/orders", { token: alice.token })).body.orders.map((o: { id: string }) => o.id)).toEqual([a]);
    expect((await t.req("GET", "/orders", { token: bob.token })).body.orders.map((o: { id: string }) => o.id)).toEqual([b]);
    expect((await t.req("GET", "/orders", { token: staff.token })).body.orders).toHaveLength(2);
  });
});

describe("prices and input", () => {
  it("takes prices from the catalog; a client-supplied price is rejected", async () => {
    const id = await newCart(alice.token);
    const sneaky = await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: key("a"), body: { sku: "TEE-RED", qty: 1, unitPrice: 1 } });
    expect(sneaky.status).toBe(400);
    expect(sneaky.body.error.code).toBe("VALIDATION_FAILED");
    const ok = await add(alice.token, id, "TEE-RED", 1);
    expect(ok.body.lines[0].unitPrice.amount).toBe(1000);
  });

  it("keeps the price a customer saw when the price later changes", async () => {
    const id = await newCart(alice.token);
    await add(alice.token, id, "TEE-RED", 1);
    t.clock.advance(1_800_000);
    await t.req("PATCH", "/variants/TEE-RED/price", { token: staff.token, body: { priceMinor: 5000 } });
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.lines[0].unitPrice.amount).toBe(1000);
    const another = await newCart(bob.token);
    expect((await add(bob.token, another, "TEE-RED", 1)).body.lines[0].unitPrice.amount).toBe(5000);
  });

  it("lets the owner remove an item, and only existing ones", async () => {
    const id = await newCart(alice.token);
    await add(alice.token, id, "TEE-RED", 1);
    await add(alice.token, id, "TEE-BLUE", 1);
    const r = await t.req("DELETE", `/orders/${id}/items/TEE-RED`, { token: alice.token, key: key("rm") });
    expect(r.status).toBe(200);
    expect(r.body.lines.map((l: { sku: string }) => l.sku)).toEqual(["TEE-BLUE"]);
    expect(r.body.subtotal.amount).toBe(2500);
    expect((await t.req("DELETE", `/orders/${id}/items/TEE-RED`, { token: alice.token, key: key("rm") })).status).toBe(400);
  });

  it("rejects unknown and deactivated products", async () => {
    const id = await newCart(alice.token);
    expect((await add(alice.token, id, "GHOST-1", 1)).status).toBe(404);
    const prod = (await t.req("GET", "/products")).body.products[0].id;
    await t.req("PATCH", `/products/${prod}`, { token: staff.token, body: { active: false } });
    expect((await add(alice.token, id, "TEE-RED", 1)).status).toBe(404);
  });

  it("rejects bad quantities and malformed ids", async () => {
    const id = await newCart(alice.token);
    for (const qty of [0, -1, 1.5, 100000]) expect((await add(alice.token, id, "TEE-RED", qty)).status).toBe(400);
    expect((await t.req("GET", "/orders/../../etc/passwd", { token: alice.token })).status).toBe(404);
    expect((await t.req("GET", `/orders/${"x".repeat(70)}`, { token: alice.token })).status).toBe(400);
    expect((await t.req("GET", `/orders/${"x".repeat(200)}`, { token: alice.token })).status).toBe(414); // refused before it reaches our code
  });

  it("cannot edit a cart after checkout", async () => {
    const id = await readyToPay(alice.token);
    const r = await add(alice.token, id, "TEE-BLUE", 1);
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("NOT_EDITABLE");
  });

  it("refuses to check out an empty cart", async () => {
    const id = await newCart(alice.token);
    expect((await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("c"), body: CHECKOUT })).status).toBe(422);
  });
});

describe("stock", () => {
  it("refuses to oversell and leaves the cart usable", async () => {
    const id = await newCart(alice.token);
    await add(alice.token, id, "TEE-RED", 11);
    const co = await t.req("POST", `/orders/${id}/checkout`, { token: alice.token, key: key("c"), body: CHECKOUT });
    expect(co).toMatchObject({ status: 409 });
    expect(co.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect((await t.req("GET", "/inventory/TEE-RED", { token: staff.token })).body.reserved).toBe(0);
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.state).toBe("cart");
  });

  it("two customers racing for the last unit: exactly one wins", async () => {
    await t.req("POST", "/inventory/TEE-BLUE/receive", { token: staff.token, body: { qty: -0 + 1, ref: "x" } }); // stock is now 11
    const a = await newCart(alice.token);
    const b = await newCart(bob.token);
    await add(alice.token, a, "TEE-BLUE", 11);
    await add(bob.token, b, "TEE-BLUE", 11);
    const [ra, rb] = await Promise.all([
      t.req("POST", `/orders/${a}/checkout`, { token: alice.token, key: key("c"), body: CHECKOUT }),
      t.req("POST", `/orders/${b}/checkout`, { token: bob.token, key: key("c"), body: CHECKOUT }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect((await t.req("GET", "/inventory/TEE-BLUE", { token: staff.token })).body).toMatchObject({ reserved: 11, available: 0 });
  });
});

describe("idempotency", () => {
  it("every order-changing request needs an Idempotency-Key", async () => {
    const id = await newCart(alice.token);
    const bad = await t.req("POST", `/orders/${id}/items`, { token: alice.token, body: { sku: "TEE-RED", qty: 1 } });
    expect(bad).toMatchObject({ status: 400 });
    expect(bad.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect((await t.req("POST", "/orders", { token: alice.token, key: "short" })).status).toBe(400);
    expect((await t.req("POST", "/orders", { token: alice.token })).status).toBe(400);
  });

  it("repeating a request returns the same result and changes nothing twice", async () => {
    const k = key("cart");
    const first = await t.req("POST", "/orders", { token: alice.token, key: k });
    const again = await t.req("POST", "/orders", { token: alice.token, key: k });
    expect(again.body.id).toBe(first.body.id);
    const addKey = key("add");
    const body = { sku: "TEE-RED", qty: 2 };
    await t.req("POST", `/orders/${first.body.id}/items`, { token: alice.token, key: addKey, body });
    await t.req("POST", `/orders/${first.body.id}/items`, { token: alice.token, key: addKey, body });
    expect((await t.req("GET", `/orders/${first.body.id}`, { token: alice.token })).body.lines[0].qty).toBe(2);
  });

  it("reusing a key for a different request is rejected", async () => {
    const id = await newCart(alice.token);
    const k = key("add");
    await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: k, body: { sku: "TEE-RED", qty: 1 } });
    const r = await t.req("POST", `/orders/${id}/items`, { token: alice.token, key: k, body: { sku: "TEE-RED", qty: 5 } });
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("two customers choosing the same key never interfere", async () => {
    const shared = "same-key-chosen-by-both";
    const a = await t.req("POST", "/orders", { token: alice.token, key: shared });
    const b = await t.req("POST", "/orders", { token: bob.token, key: shared });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).not.toBe(b.body.id);
    expect(b.body.customerId).toBe(bob.id);
  });
});

describe("stock holds", () => {
  it("paying after the checkout hold has lapsed is refused, and nobody is charged", async () => {
    const id = await readyToPay(alice.token);
    t.clock.advance(20 * 60_000); // longer than the 15 minute hold
    const r = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    expect(r).toMatchObject({ status: 409 });
    expect(r.body.error.code).toBe("RESERVATION_EXPIRED");
    expect(t.services.payments.approved).toHaveLength(0);
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.state).toBe("reserved");
  });

  it("a paid order can be shipped days later, and its stock was held the whole time", async () => {
    const id = await readyToPay(alice.token, "TEE-RED", 3);
    await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") });
    t.clock.advance(3 * 24 * 3600 * 1000);
    expect((await t.req("GET", "/inventory/TEE-RED", { token: (await t.user("staff")).token })).body).toMatchObject({ onHand: 10, reserved: 3, available: 7 });
    const later = await t.user("staff"); // yesterday's token has expired
    const shipped = await t.req("POST", `/orders/${id}/fulfill`, { token: later.token, key: key("ful") });
    expect(shipped).toMatchObject({ status: 200 });
    expect(shipped.body.state).toBe("fulfilled");
    expect((await t.req("GET", "/inventory/TEE-RED", { token: later.token })).body).toMatchObject({ onHand: 7, reserved: 0 });
  });
});

describe("payments", () => {
  it("a declined card leaves the order reserved; a new attempt can succeed", async () => {
    const id = await readyToPay(alice.token);
    const declined = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay"), body: { paymentMethod: "tok_decline" } });
    expect(declined).toMatchObject({ status: 402 });
    expect(declined.body.error.message).toBe("card declined");
    expect((await t.req("GET", `/orders/${id}`, { token: alice.token })).body.state).toBe("reserved");
    const retry = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay"), body: { paymentMethod: "tok_approve" } });
    expect(retry.body.state).toBe("paid");
    expect(t.services.payments.approved).toHaveLength(1);
  });

  it("repeating a declined request with the same key repeats the decline", async () => {
    const id = await readyToPay(alice.token);
    const k = key("pay");
    const body = { paymentMethod: "tok_insufficient" };
    expect((await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: k, body })).body.error.message).toBe("insufficient funds");
    expect((await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: k, body })).status).toBe(402);
  });

  it("a provider timeout is safe to retry with the same key and charges once", async () => {
    const id = await readyToPay(alice.token);
    const k = key("pay");
    const body = { paymentMethod: "tok_flaky" };
    const first = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: k, body });
    expect(first).toMatchObject({ status: 504 });
    expect(first.body.error.code).toBe("PAYMENT_TIMEOUT");
    const second = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: k, body });
    expect(second.body.state).toBe("paid");
    expect(t.services.payments.approved).toHaveLength(1);
  });

  it("an unknown payment method is declined", async () => {
    const id = await readyToPay(alice.token);
    const r = await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay"), body: { paymentMethod: "tok_whatever" } });
    expect(r.status).toBe(402);
  });

  it("10 simultaneous retries of one payment charge exactly once", async () => {
    const id = await readyToPay(alice.token);
    const k = key("pay");
    const results = await Promise.all(Array.from({ length: 10 }, () => t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: k })));
    expect(results.every((r) => r.status === 200 && r.body.state === "paid")).toBe(true);
    expect(t.services.payments.approved).toHaveLength(1);
  });

  it("10 different payment requests for one order charge exactly once", async () => {
    const id = await readyToPay(alice.token);
    const results = await Promise.all(Array.from({ length: 10 }, () => t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    expect(t.services.payments.approved).toHaveLength(1);
  });

  it("cannot pay an order that has not been checked out", async () => {
    const id = await newCart(alice.token);
    await add(alice.token, id, "TEE-RED", 1);
    expect((await t.req("POST", `/orders/${id}/pay`, { token: alice.token, key: key("pay") })).status).toBe(409);
    expect(t.services.payments.approved).toHaveLength(0);
  });
});
