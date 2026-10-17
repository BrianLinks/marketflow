import { beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { InMemoryInventoryStore, InventoryError, InventoryService } from "../src/index.js";

class FakeClock {
  constructor(private ms = Date.parse("2026-01-01T00:00:00Z")) {}
  now = () => new Date(this.ms);
  advance(ms: number) {
    this.ms += ms;
  }
}

let clock: FakeClock;
let svc: InventoryService;

beforeEach(() => {
  clock = new FakeClock();
  svc = new InventoryService(new InMemoryInventoryStore(), { clock: clock.now, ttlMs: 60_000 });
});

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof InventoryError ? e.code : "other"),
  );

describe("reservations", () => {
  it("reserves available stock", async () => {
    await svc.receive("A", 10, "po-1");
    await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    expect(await svc.level("A")).toEqual({ onHand: 10, reserved: 4, available: 6 });
  });

  it("refuses to oversell", async () => {
    await svc.receive("A", 3, "po-1");
    expect(await code(svc.reserve({ key: "k1", sku: "A", qty: 4 }))).toBe("INSUFFICIENT_STOCK");
    expect((await svc.level("A")).reserved).toBe(0);
  });

  it("rejects non-positive or fractional quantities", async () => {
    expect(await code(svc.reserve({ key: "k", sku: "A", qty: 0 }))).toBe("INVALID_QUANTITY");
    expect(await code(svc.receive("A", 1.5, "x"))).toBe("INVALID_QUANTITY");
  });

  it("is idempotent for a repeated key", async () => {
    await svc.receive("A", 10, "po-1");
    const first = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    const second = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    expect(second.id).toBe(first.id);
    expect((await svc.level("A")).reserved).toBe(4);
  });

  it("rejects a key reused with different parameters", async () => {
    await svc.receive("A", 10, "po-1");
    await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    expect(await code(svc.reserve({ key: "k1", sku: "A", qty: 5 }))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("frees stock when a reservation expires", async () => {
    await svc.receive("A", 5, "po-1");
    await svc.reserve({ key: "k1", sku: "A", qty: 5 });
    expect(await code(svc.reserve({ key: "k2", sku: "A", qty: 1 }))).toBe("INSUFFICIENT_STOCK");
    clock.advance(60_001);
    expect(await code(svc.reserve({ key: "k3", sku: "A", qty: 5 }))).toBe("ok");
  });
});

describe("commit and release", () => {
  it("commit deducts on-hand and clears the reservation", async () => {
    await svc.receive("A", 10, "po-1");
    const r = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    await svc.commit(r.id);
    expect(await svc.level("A")).toEqual({ onHand: 6, reserved: 0, available: 6 });
  });

  it("commit twice deducts once", async () => {
    await svc.receive("A", 10, "po-1");
    const r = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    await svc.commit(r.id);
    await svc.commit(r.id);
    expect((await svc.level("A")).onHand).toBe(6);
  });

  it("cannot commit an expired reservation", async () => {
    await svc.receive("A", 10, "po-1");
    const r = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    clock.advance(60_001);
    expect(await code(svc.commit(r.id))).toBe("RESERVATION_EXPIRED");
    expect((await svc.level("A")).onHand).toBe(10);
  });

  it("release returns stock; releasing a committed reservation fails", async () => {
    await svc.receive("A", 10, "po-1");
    const a = await svc.reserve({ key: "k1", sku: "A", qty: 4 });
    await svc.release(a.id);
    expect((await svc.level("A")).available).toBe(10);
    const b = await svc.reserve({ key: "k2", sku: "A", qty: 2 });
    await svc.commit(b.id);
    expect(await code(svc.release(b.id))).toBe("INVALID_STATE");
  });

  it("unknown reservation ids are reported", async () => {
    expect(await code(svc.commit("nope"))).toBe("RESERVATION_NOT_FOUND");
  });
});

describe("adjustments", () => {
  it("cannot drop on-hand below reserved", async () => {
    await svc.receive("A", 10, "po-1");
    await svc.reserve({ key: "k1", sku: "A", qty: 8 });
    expect(await code(svc.adjust("A", -3, "stocktake"))).toBe("BELOW_RESERVED");
    await svc.adjust("A", -2, "stocktake");
    expect((await svc.level("A")).onHand).toBe(8);
  });
});

describe("concurrency regression: competing stock updates", () => {
  it("never oversells when 200 buyers race for 30 units", async () => {
    await svc.receive("HOT", 30, "po-1");
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, (_, i) => svc.reserve({ key: `buyer-${i}`, sku: "HOT", qty: 1 })),
    );
    const won = results.filter((r) => r.status === "fulfilled").length;
    expect(won).toBe(30);
    expect(await svc.level("HOT")).toEqual({ onHand: 30, reserved: 30, available: 0 });
    expect(await svc.verifyInvariants()).toEqual([]);
  });

  it("deduplicates 50 simultaneous retries of the same request", async () => {
    await svc.receive("A", 10, "po-1");
    const results = await Promise.all(
      Array.from({ length: 50 }, () => svc.reserve({ key: "same", sku: "A", qty: 3 })),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect((await svc.level("A")).reserved).toBe(3);
  });

  it("keeps the ledger consistent when commits, releases and adjustments race", async () => {
    await svc.receive("A", 100, "po-1");
    const rs = await Promise.all(
      Array.from({ length: 40 }, (_, i) => svc.reserve({ key: `k${i}`, sku: "A", qty: 2 })),
    );
    await Promise.allSettled([
      ...rs.slice(0, 15).map((r) => svc.commit(r.id)),
      ...rs.slice(15, 30).map((r) => svc.release(r.id)),
      svc.adjust("A", -5, "damaged"),
      svc.receive("A", 20, "po-2"),
    ]);
    expect(await svc.verifyInvariants()).toEqual([]);
    expect((await svc.level("A")).onHand).toBe(100 - 30 - 5 + 20);
  });
});

describe("property: invariants hold under any command sequence", () => {
  type Cmd =
    | { t: "receive"; qty: number }
    | { t: "reserve"; qty: number }
    | { t: "commit"; i: number }
    | { t: "release"; i: number }
    | { t: "adjust"; delta: number }
    | { t: "tick"; ms: number };

  const cmd: fc.Arbitrary<Cmd> = fc.oneof(
    fc.record({ t: fc.constant("receive" as const), qty: fc.integer({ min: 1, max: 20 }) }),
    fc.record({ t: fc.constant("reserve" as const), qty: fc.integer({ min: 1, max: 15 }) }),
    fc.record({ t: fc.constant("commit" as const), i: fc.nat(30) }),
    fc.record({ t: fc.constant("release" as const), i: fc.nat(30) }),
    fc.record({ t: fc.constant("adjust" as const), delta: fc.integer({ min: -10, max: 10 }).filter((n) => n !== 0) }),
    fc.record({ t: fc.constant("tick" as const), ms: fc.integer({ min: 1, max: 40_000 }) }),
  );

  it("never goes negative, over-reserved, or out of balance with the ledger", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cmd, { maxLength: 60 }), async (cmds) => {
        const c = new FakeClock();
        const s = new InventoryService(new InMemoryInventoryStore(), { clock: c.now, ttlMs: 60_000 });
        const ids: string[] = [];
        let n = 0;
        for (const x of cmds) {
          try {
            if (x.t === "receive") await s.receive("A", x.qty, "po");
            else if (x.t === "reserve") ids.push((await s.reserve({ key: `k${n++}`, sku: "A", qty: x.qty })).id);
            else if (x.t === "commit" && ids.length) await s.commit(ids[x.i % ids.length] as string);
            else if (x.t === "release" && ids.length) await s.release(ids[x.i % ids.length] as string);
            else if (x.t === "adjust") await s.adjust("A", x.delta, "count");
            else if (x.t === "tick") c.advance(x.ms);
          } catch (e) {
            if (!(e instanceof InventoryError)) throw e;
          }
          expect(await s.verifyInvariants()).toEqual([]);
        }
      }),
      { numRuns: 100 },
    );
  });
});
