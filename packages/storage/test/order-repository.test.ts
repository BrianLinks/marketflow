import { describe, expect, it } from "vitest";
import { money } from "@marketflow/money";
import { addItem, createOrder, transition } from "@marketflow/orders";
import { openDatabase, SqliteOrderRepository, StorageError } from "../src/index.js";
import { useTempDb } from "./helpers.js";

const t = (s: string) => new Date(`${s}T10:00:00Z`);
const usd = (n: number) => money(n, "USD");

function sampleOrder() {
  const cart = addItem(addItem(createOrder("o1", "USD", t("2026-01-01")), "A", 2, usd(2500)), "B", 1, usd(999));
  return transition(cart, "reserved", t("2026-01-02"), { reservationIds: ["r1", "r2"] });
}

describe("sqlite order repository", () => {
  const tmp = useTempDb();

  it("returns undefined for an unknown order", async () => {
    expect(await new SqliteOrderRepository(openDatabase()).get("nope")).toBeUndefined();
  });

  it("round-trips an order exactly, with real Dates and Money", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    const order = sampleOrder();
    await repo.save(order);
    const loaded = await repo.get("o1");
    expect(loaded).toEqual(order);
    expect(loaded?.history[0]?.at).toBeInstanceOf(Date);
    expect(loaded?.history[1]?.at.toISOString()).toBe("2026-01-02T10:00:00.000Z");
  });

  it("keeps paid and refund amounts", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    const paid = transition(sampleOrder(), "paid", t("2026-01-03"), { paidAmount: usd(5999) });
    const cancelled = transition(paid, "cancelled", t("2026-01-04"), { refundDue: usd(5999) });
    await repo.save(cancelled);
    expect((await repo.get("o1"))?.refundDue).toEqual(usd(5999));
  });

  it("accepts newer versions and refuses stale or repeated saves", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    const v1 = createOrder("o1", "USD", t("2026-01-01"));
    const v2 = addItem(v1, "A", 1, usd(100));
    await repo.save(v2);
    await expect(repo.save(v2)).rejects.toMatchObject({ code: "STALE_WRITE" });
    await expect(repo.save(v1)).rejects.toBeInstanceOf(StorageError);
    await repo.save(addItem(v2, "B", 1, usd(100)));
    expect((await repo.get("o1"))?.lines).toHaveLength(2);
  });

  it("a stale save leaves the stored order untouched", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    const v2 = addItem(createOrder("o1", "USD", t("2026-01-01")), "A", 1, usd(100));
    await repo.save(v2);
    await repo.save(createOrder("o1", "USD", t("2026-01-01"))).catch(() => undefined);
    expect((await repo.get("o1"))?.version).toBe(v2.version);
  });

  it("persists across a restart", async () => {
    const file = tmp.path();
    const db = tmp.open(file);
    await new SqliteOrderRepository(db).save(sampleOrder());
    db.close();
    expect(await new SqliteOrderRepository(tmp.open(file)).get("o1")).toEqual(sampleOrder());
  });
});
