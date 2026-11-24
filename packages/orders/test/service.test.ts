import { beforeEach, describe, expect, it } from "vitest";
import { money } from "@marketflow/money";
import { InMemoryInventoryStore, InventoryService } from "@marketflow/inventory";
import {
  InMemoryOrderRepository, type Order, OrderError, type OrderQuote, OrderService, type PaymentPort, type PaymentRequest,
  type PaymentResult,
} from "../src/index.js";

const usd = (n: number) => money(n, "USD");

class FakePayments implements PaymentPort {
  calls: PaymentRequest[] = [];
  decline = false;
  async charge(req: PaymentRequest): Promise<PaymentResult> {
    await Promise.resolve(); // yield, so concurrent callers genuinely interleave
    this.calls.push(req);
    return this.decline
      ? { status: "declined", reason: "card declined" }
      : { status: "approved", reference: `pay-${this.calls.length}` };
  }
}

let inventory: InventoryService;
let payments: FakePayments;
let orders: OrderService;

beforeEach(() => {
  inventory = new InventoryService(new InMemoryInventoryStore());
  payments = new FakePayments();
  orders = new OrderService({ orders: new InMemoryOrderRepository(), inventory, payments });
});

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof OrderError ? e.code : e instanceof Error && "code" in e ? String(e.code) : "other"),
  );

async function readyCart(id: string, lines: Array<[string, number, number]>) {
  await orders.createCart(`${id}-create`, id, "USD");
  for (const [sku, qty, price] of lines) await orders.addItem(`${id}-add-${sku}`, id, sku, qty, usd(price));
}

describe("happy path", () => {
  it("moves cart -> reserved -> paid -> fulfilled and updates stock", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 3, 1000]]);
    await orders.checkout("c1", "o1");
    expect(await inventory.level("A")).toEqual({ onHand: 10, reserved: 3, available: 7 });
    const paid = await orders.pay("p1", "o1");
    expect(paid.paidAmount?.amount).toBe(3000);
    const done = await orders.fulfill("f1", "o1");
    expect(done.state).toBe("fulfilled");
    expect(done.history.map((h) => h.to)).toEqual(["cart", "reserved", "paid", "fulfilled"]);
    expect(await inventory.level("A")).toEqual({ onHand: 7, reserved: 0, available: 7 });
  });
});

describe("guards", () => {
  it("rejects out-of-order operations", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 1, 100]]);
    expect(await code(orders.pay("p1", "o1"))).toBe("INVALID_TRANSITION");
    expect(await code(orders.fulfill("f1", "o1"))).toBe("INVALID_TRANSITION");
    expect(payments.calls).toHaveLength(0);
  });
  it("rejects empty carts, unknown orders and blank keys", async () => {
    await orders.createCart("k0", "o1", "USD");
    expect(await code(orders.checkout("k1", "o1"))).toBe("EMPTY_CART");
    expect(await code(orders.checkout("k2", "ghost"))).toBe("NOT_FOUND");
    expect(await code(orders.checkout(" ", "o1"))).toBe("INVALID_INPUT");
  });
  it("refuses a duplicate order id", async () => {
    await orders.createCart("k1", "o1", "USD");
    expect(await code(orders.createCart("k2", "o1", "USD"))).toBe("ALREADY_EXISTS");
  });
});

describe("checkout is all-or-nothing", () => {
  it("releases earlier lines when a later line is out of stock", async () => {
    await inventory.receive("A", 5, "po");
    await inventory.receive("B", 1, "po");
    await readyCart("o1", [["A", 2, 100], ["B", 2, 100]]);
    expect(await code(orders.checkout("c1", "o1"))).toBe("INSUFFICIENT_STOCK");
    expect((await orders.get("o1"))?.state).toBe("cart");
    expect(await inventory.level("A")).toEqual({ onHand: 5, reserved: 0, available: 5 });
  });
  it("can be retried after the cart is fixed", async () => {
    await inventory.receive("A", 5, "po");
    await inventory.receive("B", 1, "po");
    await readyCart("o1", [["A", 2, 100], ["B", 2, 100]]);
    await code(orders.checkout("c1", "o1"));
    await orders.removeItem("rm", "o1", "B");
    expect((await orders.checkout("c2", "o1")).state).toBe("reserved");
  });
});

const quoteFor = (order: Order, total: number, inputs: Record<string, unknown> = { region: "KE" }): OrderQuote => ({
  inputs,
  taxInclusive: false,
  lines: order.lines.map((l) => ({ sku: l.sku, qty: l.qty, gross: usd(l.unitPrice.amount * l.qty), discount: usd(0), net: usd(l.unitPrice.amount * l.qty), tax: usd(0) })),
  subtotal: usd(total), discountTotal: usd(0), shipping: usd(0), taxTotal: usd(0), total: usd(total),
  appliedPromotions: [], rejectedCodes: [],
});

describe("checkout with a quote", () => {
  it("stores the quote and charges its total, not the plain subtotal", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 2, 1000]]);
    const quote = quoteFor((await orders.get("o1")) as Order, 2320);
    const reserved = await orders.checkout("c1", "o1", quote);
    expect(reserved.quote?.total.amount).toBe(2320);
    await orders.pay("p1", "o1");
    expect(payments.calls[0]?.amount.amount).toBe(2320);
    expect((await orders.get("o1"))?.paidAmount?.amount).toBe(2320);
  });

  it("without a quote, the lines are summed as before", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 2, 1000]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    expect(payments.calls[0]?.amount.amount).toBe(2000);
  });

  it("rejects a quote that does not match the order, and reserves nothing", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 2, 1000]]);
    const order = (await orders.get("o1")) as Order;
    const wrongQty = { ...quoteFor(order, 100), lines: [{ ...quoteFor(order, 100).lines[0]!, qty: 3 }] };
    const wrongSku = { ...quoteFor(order, 100), lines: [{ ...quoteFor(order, 100).lines[0]!, sku: "B" }] };
    const wrongCurrency = { ...quoteFor(order, 100), total: money(100, "KES") };
    const negative = quoteFor(order, -5);
    for (const q of [wrongQty, wrongSku, wrongCurrency, negative]) {
      expect(await code(orders.checkout(`c-${Math.random()}`, "o1", q))).toBe("INVALID_INPUT");
    }
    expect((await orders.get("o1"))?.state).toBe("cart");
    expect((await inventory.level("A")).reserved).toBe(0);
  });

  it("a retry with the same key and same choices returns the original, even if the quote differs", async () => {
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 1, 1000]]);
    const order = (await orders.get("o1")) as Order;
    const first = await orders.checkout("c1", "o1", quoteFor(order, 1160));
    const retry = await orders.checkout("c1", "o1", quoteFor(order, 1000));
    expect(retry.quote?.total.amount).toBe(first.quote?.total.amount);
    expect(await code(orders.checkout("c1", "o1", quoteFor(order, 1160, { region: "US" })))).toBe("IDEMPOTENCY_CONFLICT");
  });
});

describe("hooks", () => {
  const seen: string[] = [];
  const withHooks = (hooks: import("../src/index.js").OrderHooks) => {
    seen.length = 0;
    orders = new OrderService({ orders: new InMemoryOrderRepository(), inventory, payments, hooks });
  };

  it("run at the right moments, in order, with the right orders", async () => {
    withHooks({
      afterCharge: async (o, c) => void seen.push(`charge:${o.state}:${c.amount.amount}:${c.reference}`),
      afterFulfilled: async (o) => void seen.push(`fulfilled:${o.state}`),
      afterCancelled: async (o) => void seen.push(`cancelled:${o.state}`),
    });
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 2, 500]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    await orders.fulfill("f1", "o1");
    await readyCart("o2", [["A", 1, 500]]);
    await orders.checkout("c2", "o2");
    await orders.pay("p2", "o2");
    await orders.cancel("x2", "o2");
    expect(seen).toEqual(["charge:reserved:1000:pay-1", "fulfilled:paid", "charge:reserved:500:pay-2", "cancelled:paid"]);
  });

  it("a failing payment hook leaves the order unpaid so the same request can be retried", async () => {
    let fail = true;
    withHooks({ afterCharge: async () => { if (fail) throw new Error("books unavailable"); } });
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 1, 500]]);
    await orders.checkout("c1", "o1");
    await expect(orders.pay("p1", "o1")).rejects.toThrow("books unavailable");
    expect((await orders.get("o1"))?.state).toBe("reserved");
    fail = false;
    expect((await orders.pay("p1", "o1")).state).toBe("paid");
  });

  it("a failing cancel hook does not cancel the order or lose the stock hold decision", async () => {
    let fail = true;
    withHooks({ afterCancelled: async () => { if (fail) throw new Error("refund failed"); } });
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 1, 500]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    await expect(orders.cancel("x1", "o1")).rejects.toThrow("refund failed");
    expect((await orders.get("o1"))?.state).toBe("paid");
    fail = false;
    expect((await orders.cancel("x1", "o1")).state).toBe("cancelled");
    expect((await inventory.level("A")).available).toBe(10);
  });

  it("an order service without hooks behaves as before", async () => {
    withHooks({});
    await inventory.receive("A", 10, "po");
    await readyCart("o1", [["A", 1, 500]]);
    await orders.checkout("c1", "o1");
    expect((await orders.pay("p1", "o1")).state).toBe("paid");
  });
});

describe("stock holds around payment", () => {
  const DAY = 24 * 3600 * 1000;
  let now = Date.parse("2026-01-01T00:00:00Z");
  const clock = () => new Date(now);
  function shop() {
    now = Date.parse("2026-01-01T00:00:00Z");
    const inv = new InventoryService(new InMemoryInventoryStore(), { clock, ttlMs: 60_000 }); // checkout holds stock for 1 minute
    const pay = new FakePayments();
    const svc = new OrderService({ orders: new InMemoryOrderRepository(), inventory: inv, payments: pay, clock });
    return { inv, pay, svc };
  }
  async function reserved(svc: OrderService, inv: InventoryService, id = "o1", qty = 3) {
    await inv.receive("A", 10, "po");
    await svc.createCart(`c-${id}`, id, "USD");
    await svc.addItem(`a-${id}`, id, "A", qty, usd(1000));
    await svc.checkout(`k-${id}`, id);
  }

  it("a paid order can ship days after the checkout hold would have lapsed", async () => {
    const { inv, svc } = shop();
    await reserved(svc, inv);
    now += 30_000; // pays 30 seconds in, inside the 1 minute hold
    await svc.pay("p1", "o1");
    now += 3 * DAY; // shipped three days later
    expect((await svc.fulfill("f1", "o1")).state).toBe("fulfilled");
    expect(await inv.level("A")).toEqual({ onHand: 7, reserved: 0, available: 7 });
    expect(await inv.verifyInvariants()).toEqual([]);
  });

  it("nobody is charged when the hold has already lapsed", async () => {
    const { inv, pay, svc } = shop();
    await reserved(svc, inv);
    now += 61_000; // too late
    expect(await code(svc.pay("p1", "o1"))).toBe("RESERVATION_EXPIRED");
    expect(pay.calls).toHaveLength(0);
    expect((await svc.get("o1"))?.state).toBe("reserved");
  });

  it("a paid order's stock stays held however long it waits, and cannot be sold to someone else", async () => {
    const { inv, svc } = shop();
    await reserved(svc, inv, "o1", 10); // all of it
    now += 1000;
    await svc.pay("p1", "o1");
    now += 400 * DAY;
    expect(await inv.level("A")).toEqual({ onHand: 10, reserved: 10, available: 0 });
    await svc.createCart("c2", "o2", "USD");
    await svc.addItem("a2", "o2", "A", 1, usd(1000));
    expect(await code(svc.checkout("k2", "o2"))).toBe("INSUFFICIENT_STOCK");
  });

  it("cancelling a long-waiting paid order puts the stock back", async () => {
    const { inv, svc } = shop();
    await reserved(svc, inv);
    now += 1000;
    await svc.pay("p1", "o1");
    now += 20 * DAY;
    await svc.cancel("x1", "o1");
    expect((await inv.level("A")).available).toBe(10);
  });

  it("a declined payment does not hold the stock for longer than one payment window", async () => {
    const { inv, pay, svc } = shop();
    await reserved(svc, inv);
    now += 30_000;
    pay.decline = true;
    expect(await code(svc.pay("p1", "o1"))).toBe("PAYMENT_DECLINED");
    now += 14 * 60_000; // still inside the 15 minute payment window
    expect((await inv.level("A")).reserved).toBe(3);
    now += 2 * 60_000; // past it
    expect((await inv.level("A")).reserved).toBe(0);
  });
});

describe("payments", () => {
  it("a decline keeps the order reserved and can be retried with a new key", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 1, 100]]);
    await orders.checkout("c1", "o1");
    payments.decline = true;
    expect(await code(orders.pay("p1", "o1"))).toBe("PAYMENT_DECLINED");
    expect((await orders.get("o1"))?.state).toBe("reserved");
    payments.decline = false;
    expect((await orders.pay("p2", "o1")).state).toBe("paid");
  });
});

describe("cancellation", () => {
  it("releases stock for a reserved order", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 2, 100]]);
    await orders.checkout("c1", "o1");
    const o = await orders.cancel("x1", "o1");
    expect(o.refundDue).toBeNull();
    expect((await inventory.level("A")).available).toBe(5);
  });
  it("flags the refund owed for a paid order", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 2, 250]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    const o = await orders.cancel("x1", "o1");
    expect(o.state).toBe("cancelled");
    expect(o.refundDue?.amount).toBe(500);
    expect((await inventory.level("A")).available).toBe(5);
  });
  it("a fulfilled order cannot be cancelled but can be returned", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 1, 100]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    await orders.fulfill("f1", "o1");
    expect(await code(orders.cancel("x1", "o1"))).toBe("INVALID_TRANSITION");
    expect((await orders.markReturned("r1", "o1")).state).toBe("returned");
  });
});

describe("idempotency", () => {
  it("repeating a pay request charges once and returns the same order", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 1, 100]]);
    await orders.checkout("c1", "o1");
    const a = await orders.pay("p1", "o1");
    const b = await orders.pay("p1", "o1");
    expect(b).toEqual(a);
    expect(payments.calls).toHaveLength(1);
  });
  it("rejects a key reused for a different request", async () => {
    await orders.createCart("k1", "o1", "USD");
    expect(await code(orders.createCart("k1", "o2", "USD"))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(orders.addItem("k1", "o1", "A", 1, usd(1)))).toBe("IDEMPOTENCY_CONFLICT");
  });
});

describe("concurrency regressions", () => {
  it("20 simultaneous retries of one pay request charge exactly once", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 1, 100]]);
    await orders.checkout("c1", "o1");
    await Promise.all(Array.from({ length: 20 }, () => orders.pay("same", "o1")));
    expect(payments.calls).toHaveLength(1);
  });

  it("10 different pay requests for one order charge exactly once", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 1, 100]]);
    await orders.checkout("c1", "o1");
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => orders.pay(`p${i}`, "o1")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(payments.calls).toHaveLength(1);
  });

  it("two orders racing for the last unit: exactly one wins", async () => {
    await inventory.receive("LAST", 1, "po");
    await readyCart("a", [["LAST", 1, 100]]);
    await readyCart("b", [["LAST", 1, 100]]);
    const results = await Promise.allSettled([orders.checkout("ca", "a"), orders.checkout("cb", "b")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await inventory.level("LAST")).toEqual({ onHand: 1, reserved: 1, available: 0 });
    expect(await inventory.verifyInvariants()).toEqual([]);
  });

  it("cancel racing fulfil on a paid order ends consistent", async () => {
    await inventory.receive("A", 5, "po");
    await readyCart("o1", [["A", 2, 100]]);
    await orders.checkout("c1", "o1");
    await orders.pay("p1", "o1");
    await Promise.allSettled([orders.fulfill("f1", "o1"), orders.cancel("x1", "o1")]);
    const o = await orders.get("o1");
    expect(["fulfilled", "cancelled"]).toContain(o?.state);
    expect(await inventory.verifyInvariants()).toEqual([]);
    const level = await inventory.level("A");
    expect(level.onHand).toBe(o?.state === "fulfilled" ? 3 : 5);
    expect(level.reserved).toBe(0);
  });
});
