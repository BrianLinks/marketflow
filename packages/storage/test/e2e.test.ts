import { describe, expect, it } from "vitest";
import { money } from "@marketflow/money";
import { InventoryService } from "@marketflow/inventory";
import { OrderService, type PaymentPort } from "@marketflow/orders";
import { SqliteInventoryStore, SqliteOrderRepository } from "../src/index.js";
import { useTempDb } from "./helpers.js";

const usd = (n: number) => money(n, "USD");

class CountingPayments implements PaymentPort {
  charges = 0;
  async charge() {
    await Promise.resolve();
    this.charges++;
    return { status: "approved" as const, reference: `pay-${this.charges}` };
  }
}

describe("orders and inventory on SQLite", () => {
  const tmp = useTempDb();

  function boot(file: string) {
    const db = tmp.open(file);
    const inventory = new InventoryService(new SqliteInventoryStore(db));
    const payments = new CountingPayments();
    const orders = new OrderService({ orders: new SqliteOrderRepository(db), inventory, payments });
    return { inventory, payments, orders };
  }

  it("runs a full order, and the result is still there after a restart", async () => {
    const file = tmp.path();
    const app = boot(file);
    await app.inventory.receive("A", 10, "po");
    await app.orders.createCart("k1", "o1", "USD");
    await app.orders.addItem("k2", "o1", "A", 3, usd(1000));
    await app.orders.checkout("k3", "o1");
    await app.orders.pay("k4", "o1");
    await app.orders.fulfill("k5", "o1");

    const restarted = boot(file);
    const order = await restarted.orders.get("o1");
    expect(order?.state).toBe("fulfilled");
    expect(order?.history.map((h) => h.to)).toEqual(["cart", "reserved", "paid", "fulfilled"]);
    expect(await restarted.inventory.level("A")).toEqual({ onHand: 7, reserved: 0, available: 7 });
    expect(await restarted.inventory.verifyInvariants()).toEqual([]);
  });

  it("cancelling a reserved order puts the stock back, durably", async () => {
    const file = tmp.path();
    const app = boot(file);
    await app.inventory.receive("A", 5, "po");
    await app.orders.createCart("k1", "o1", "USD");
    await app.orders.addItem("k2", "o1", "A", 5, usd(100));
    await app.orders.checkout("k3", "o1");
    expect((await app.inventory.level("A")).available).toBe(0);
    await app.orders.cancel("k4", "o1");
    expect((await boot(file).inventory.level("A")).available).toBe(5);
  });

  it("two orders racing for the last unit: exactly one wins, and the loser leaves no stock held", async () => {
    const app = boot(tmp.path());
    await app.inventory.receive("LAST", 1, "po");
    for (const id of ["a", "b"]) {
      await app.orders.createCart(`c-${id}`, id, "USD");
      await app.orders.addItem(`i-${id}`, id, "LAST", 1, usd(100));
    }
    const results = await Promise.allSettled([app.orders.checkout("ka", "a"), app.orders.checkout("kb", "b")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await app.inventory.level("LAST")).toEqual({ onHand: 1, reserved: 1, available: 0 });
  });

  it("20 simultaneous pay retries charge once", async () => {
    const app = boot(tmp.path());
    await app.inventory.receive("A", 5, "po");
    await app.orders.createCart("c", "o1", "USD");
    await app.orders.addItem("i", "o1", "A", 1, usd(100));
    await app.orders.checkout("k", "o1");
    await Promise.all(Array.from({ length: 20 }, () => app.orders.pay("same", "o1")));
    expect(app.payments.charges).toBe(1);
  });
});
