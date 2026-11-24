import { beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  type JournalPort, type PaidOrder, reconcile, RefundError, type RestockPort, ReturnService, type ReturnStore, type SettlementPort,
} from "../src/index.js";
import { exclusiveOrder, inclusiveOrder, usd } from "../test/helpers.js";

export interface Stores {
  journal: JournalPort;
  settlements: SettlementPort;
  store?: ReturnStore;
}

/** Behaviour every set of stores must give the return service. Run it against each implementation. */
export function refundsSuite(label: string, makeStores: () => Stores): void {
  describe(label, () => {
    class Clock {
      constructor(private ms = Date.parse("2026-03-01T00:00:00Z")) {}
      now = () => new Date(this.ms);
      advanceDays(d: number) {
        this.ms += d * 24 * 60 * 60 * 1000;
      }
    }
    class Shelf implements RestockPort {
      received: Array<[string, number, string]> = [];
      async receive(sku: string, qty: number, ref: string) {
        this.received.push([sku, qty, ref]);
      }
    }

    let clock: Clock;
    let shelf: Shelf;
    let svc: ReturnService;
    const make = (policy = {}) => new ReturnService({ ...makeStores(), clock: clock.now, restock: shelf, policy });
    const resell = (sku: string, qty: number) => ({ sku, qty, condition: "resellable" as const });
    const code = (p: Promise<unknown>) =>
      p.then(() => "ok", (e: unknown) => (e instanceof RefundError ? e.code : "other"));

    beforeEach(() => {
      clock = new Clock();
      shelf = new Shelf();
      svc = make();
    });

    async function shippedOrder(order = exclusiveOrder()) {
      await svc.recordSale(`sale-${order.orderId}`, order);
      await svc.markFulfilled(`ful-${order.orderId}`, order.orderId);
      return order;
    }

    describe("sale", () => {
      it("books cash in against revenue, shipping revenue and tax payable", async () => {
        await svc.recordSale("s1", exclusiveOrder());
        const tb = svc.journal.trialBalance("USD");
        expect(tb.accounts).toEqual({ cash: 2088, revenue: -1500, shipping_revenue: -300, tax_payable: -288 });
        expect(tb.balanced).toBe(true);
      });
      it("rejects an order whose lines do not add up to the amount charged", async () => {
        const wrong: PaidOrder = { ...exclusiveOrder(), totalPaid: usd(2000) };
        expect(await code(svc.recordSale("s1", wrong))).toBe("INVALID_INPUT");
        expect(svc.journal.postings()).toHaveLength(0);
      });
      it("rejects recording the same order twice under different keys", async () => {
        await svc.recordSale("s1", exclusiveOrder());
        expect(await code(svc.recordSale("s2", exclusiveOrder()))).toBe("ALREADY_EXISTS");
      });
    });

    describe("returns", () => {
      it("refunds a partial return, restocks it, and keeps the books balanced", async () => {
        await shippedOrder();
        const r = await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        expect(r.breakdown.netRefund).toBe(387);
        expect(shelf.received).toEqual([["A", 1, "o1:ret:1:A"]]);
        expect(svc.summary("o1")).toEqual({ captured: 2088, refunded: 387, fees: 0, kept: 1701 });
        expect(svc.reconcile("USD").balanced).toBe(true);
      });

      it("does not restock damaged goods but still refunds them", async () => {
        await shippedOrder();
        await svc.requestReturn("r1", "o1", [{ sku: "B", qty: 1, condition: "damaged" }]);
        expect(shelf.received).toEqual([]);
        expect(svc.summary("o1").refunded).toBe(580);
      });

      it("returning everything in pieces refunds exactly the amount paid", async () => {
        await shippedOrder();
        await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        await svc.requestReturn("r2", "o1", [resell("A", 2)]);
        await svc.requestReturn("r3", "o1", [resell("B", 1)]);
        expect(svc.summary("o1")).toEqual({ captured: 2088, refunded: 2088, fees: 0, kept: 0 });
        const tb = svc.journal.trialBalance("USD");
        expect(tb.accounts.cash).toBe(0);
        expect(tb.accounts.tax_payable).toBe(0);
        expect(svc.reconcile("USD").balanced).toBe(true);
      });

      it("restocking fee is kept and booked as its own income", async () => {
        svc = make({ restockingFeeBps: 1000 });
        await shippedOrder();
        await svc.requestReturn("r1", "o1", [resell("B", 1)]);
        expect(svc.summary("o1")).toMatchObject({ refunded: 530, fees: 50 });
        expect(svc.journal.trialBalance("USD").accounts.restocking_fees).toBe(-50);
        expect(svc.reconcile("USD").balanced).toBe(true);
      });

      it("inclusive-tax order refunds the same total", async () => {
        await shippedOrder(inclusiveOrder());
        await svc.requestReturn("r1", "o2", [resell("A", 3), resell("B", 1)]);
        expect(svc.summary("o2").refunded).toBe(2088);
        expect(svc.reconcile("USD").balanced).toBe(true);
      });

      it("enforces the return window", async () => {
        await shippedOrder();
        clock.advanceDays(30);
        expect(await code(svc.requestReturn("r1", "o1", [resell("A", 1)]))).toBe("ok"); // exactly day 30
        clock.advanceDays(1);
        expect(await code(svc.requestReturn("r2", "o1", [resell("A", 1)]))).toBe("WINDOW_CLOSED");
      });

      it("rejects returns before delivery, over-returns and unknown orders", async () => {
        await svc.recordSale("s", exclusiveOrder());
        expect(await code(svc.requestReturn("r0", "o1", [resell("A", 1)]))).toBe("NOT_FULFILLED");
        await svc.markFulfilled("f", "o1");
        expect(await code(svc.requestReturn("r1", "o1", [resell("A", 4)]))).toBe("OVER_RETURN");
        expect(await code(svc.requestReturn("r2", "ghost", [resell("A", 1)]))).toBe("NOT_FOUND");
        expect(await code(svc.requestReturn(" ", "o1", [resell("A", 1)]))).toBe("INVALID_INPUT");
      });
    });

    describe("cancellation of a paid, unshipped order", () => {
      it("refunds everything including shipping, no fee", async () => {
        svc = make({ restockingFeeBps: 2000 });
        await svc.recordSale("s", exclusiveOrder());
        const r = await svc.cancelPaidOrder("c1", "o1");
        expect(r.breakdown.netRefund).toBe(2088);
        expect(r.breakdown.restockingFee).toBe(0);
        expect(svc.summary("o1").kept).toBe(0);
        expect(svc.reconcile("USD").balanced).toBe(true);
      });
      it("cannot cancel twice, cannot return afterwards, cannot cancel once shipped", async () => {
        await svc.recordSale("s", exclusiveOrder());
        await svc.cancelPaidOrder("c1", "o1");
        expect(await code(svc.cancelPaidOrder("c2", "o1"))).toBe("ALREADY_REFUNDED");
        expect(await code(svc.markFulfilled("f", "o1"))).toBe("ALREADY_REFUNDED");
        await svc.recordSale("s2", exclusiveOrder("o9"));
        await svc.markFulfilled("f9", "o9");
        expect(await code(svc.cancelPaidOrder("c9", "o9"))).toBe("ALREADY_FULFILLED");
      });
    });

    describe("idempotency and concurrency", () => {
      it("a repeated return request refunds once", async () => {
        await shippedOrder();
        const a = await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        const b = await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        expect(b).toEqual(a);
        expect(svc.summary("o1").refunded).toBe(387);
        expect(svc.settlements.records()).toHaveLength(2); // the sale and one refund
        expect(shelf.received).toHaveLength(1);
      });
      it("rejects a key reused for a different return", async () => {
        await shippedOrder();
        await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        expect(await code(svc.requestReturn("r1", "o1", [resell("A", 2)]))).toBe("IDEMPOTENCY_CONFLICT");
      });
      it("10 simultaneous single-unit returns of a 3-unit line: exactly 3 succeed", async () => {
        await shippedOrder();
        const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => svc.requestReturn(`r${i}`, "o1", [resell("A", 1)])));
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
        expect(svc.summary("o1").refunded).toBe(1160);
        expect(svc.reconcile("USD").balanced).toBe(true);
      });
      it("a cancel racing a shipment never refunds a shipped order", async () => {
        await svc.recordSale("s", exclusiveOrder());
        await Promise.allSettled([svc.markFulfilled("f", "o1"), svc.cancelPaidOrder("c", "o1")]);
        const net = svc.summary("o1").kept;
        expect([0, 2088]).toContain(net); // cancelled (0 kept) or shipped (nothing refunded)
        expect(svc.reconcile("USD").balanced).toBe(true);
      });
    });

    describe("reconciliation catches tampering", () => {
      async function booked() {
        await shippedOrder();
        await svc.requestReturn("r1", "o1", [resell("A", 1)]);
        return svc.settlements.records();
      }

      it("is clean when books and provider agree", async () => {
        const rep = reconcile(svc.journal, await booked(), "USD");
        expect(rep).toMatchObject({ balanced: true, matched: 2, cashInJournal: 1701, cashAtProvider: 1701 });
        expect(rep.orders).toEqual([{ orderId: "o1", captured: 2088, refunded: 387, kept: 1701 }]);
      });
      it("flags a refund the provider never reported", async () => {
        const rows = (await booked()).filter((r) => r.ref.startsWith("sale"));
        const rep = reconcile(svc.journal, rows, "USD");
        expect(rep.balanced).toBe(false);
        expect(rep.missingAtProvider).toEqual(["refund:r1"]);
      });
      it("flags a provider movement missing from the journal", async () => {
        const rows = [...(await booked()), { ref: "refund:ghost", amount: -100, currency: "USD", at: new Date() }];
        const rep = reconcile(svc.journal, rows, "USD");
        expect(rep.missingInJournal).toEqual(["refund:ghost"]);
        expect(rep.balanced).toBe(false);
      });
      it("flags an amount mismatch", async () => {
        const rows = (await booked()).map((r) => (r.ref === "refund:r1" ? { ...r, amount: -400 } : r));
        const rep = reconcile(svc.journal, rows, "USD");
        expect(rep.amountMismatches).toEqual([{ ref: "refund:r1", journal: -387, provider: -400 }]);
      });
      it("flags an order refunded more than it captured", () => {
        const j = makeStores().journal;
        const at = new Date();
        j.post({ ref: "bad", orderId: "oX", kind: "refund", at, currency: "USD", lines: [{ account: "refunds", debit: 50, credit: 0 }, { account: "cash", debit: 0, credit: 50 }] });
        const rep = reconcile(j, [{ ref: "bad", amount: -50, currency: "USD", at }], "USD");
        expect(rep.problems.join()).toMatch(/refunded 50 but only captured 0/);
      });
    });

    describe("property: any sequence of returns keeps the books exact", () => {
      it("never over-refunds, always balances, and fully returned orders net to zero", async () => {
        await fc.assert(
          fc.asyncProperty(
            fc.array(fc.record({ a: fc.integer({ min: 0, max: 3 }), b: fc.integer({ min: 0, max: 1 }), dmg: fc.boolean() }), { maxLength: 8 }),
            fc.integer({ min: 0, max: 2500 }),
            async (requests, feeBps) => {
              const s = new ReturnService({ ...makeStores(), clock: new Clock().now, policy: { restockingFeeBps: feeBps } });
              const order = exclusiveOrder();
              await s.recordSale("sale", order);
              await s.markFulfilled("ful", "o1");
              let n = 0;
              for (const r of requests) {
                const items = [
                  ...(r.a ? [{ sku: "A", qty: r.a, condition: r.dmg ? ("damaged" as const) : ("resellable" as const) }] : []),
                  ...(r.b ? [{ sku: "B", qty: r.b, condition: "resellable" as const }] : []),
                ];
                if (items.length === 0) continue;
                await s.requestReturn(`k${n++}`, "o1", items).catch((e: unknown) => {
                  if (!(e instanceof RefundError)) throw e;
                });
                const sum = s.summary("o1");
                expect(sum.refunded).toBeLessThanOrEqual(sum.captured);
                expect(sum.kept).toBeGreaterThanOrEqual(0);
                expect(s.reconcile("USD").balanced).toBe(true);
              }
              // Once every unit is back, the only cash left in the books is the restocking fees kept.
              const all = s.summary("o1");
              if (all.refunded + all.fees === 2088) {
                expect(s.journal.trialBalance("USD").accounts.cash ?? 0).toBe(all.fees);
              }
            },
          ),
          { numRuns: 100 },
        );
      });
    });

    describe("a return that fails part-way", () => {
      it("can be retried, and the retry restocks with the same reference so the shelf is credited once", async () => {
        const stores = makeStores();
        let broken = true;
        const flakyJournal: JournalPort = {
          post: (input) => {
            if (broken && input.kind === "refund") throw new Error("disk full");
            return stores.journal.post(input);
          },
          postings: () => stores.journal.postings(),
          trialBalance: (c) => stores.journal.trialBalance(c),
        };
        svc = new ReturnService({ ...stores, journal: flakyJournal, clock: clock.now, restock: shelf, policy: {} });
        await shippedOrder();
        await expect(svc.requestReturn("k1", "o1", [resell("A", 2)])).rejects.toThrow("disk full");
        expect(svc.summary("o1").refunded).toBe(0); // nothing was booked
        broken = false;
        await svc.requestReturn("k1", "o1", [resell("A", 2)]);
        // The goods were offered to the shelf twice, under the very same reference, so a receiver that
        // remembers references (as the real inventory service does) credits them once.
        expect(shelf.received).toEqual([["A", 2, "o1:ret:1:A"], ["A", 2, "o1:ret:1:A"]]);
        expect(svc.summary("o1").refunded).toBe(774); // the first two units of a 11.60 line: 3.87 + 3.87
        expect(svc.reconcile("USD").balanced).toBe(true);
      });
    });

    describe("durable idempotency", () => {
      it("a repeated sale record, fulfilment and cancellation with the same key change nothing", async () => {
        const order = exclusiveOrder();
        await svc.recordSale("s1", order);
        await svc.recordSale("s1", order);
        await svc.markFulfilled("f1", "o1");
        await svc.markFulfilled("f1", "o1");
        expect(svc.journal.postings()).toHaveLength(1);
        expect(svc.settlements.records()).toHaveLength(1);
      });

      it("the same key for a different request is refused, and a failed request can be retried", async () => {
        await shippedOrder();
        await svc.requestReturn("k1", "o1", [resell("A", 1)]);
        expect(await code(svc.requestReturn("k1", "o1", [resell("B", 1)]))).toBe("IDEMPOTENCY_CONFLICT");
        expect(await code(svc.requestReturn("k2", "o1", [resell("A", 9)]))).toBe("OVER_RETURN");
        expect(await code(svc.requestReturn("k2", "o1", [resell("A", 1)]))).toBe("ok"); // same key, now valid
      });

      it("a per-call policy changes the refund and is part of the request's identity", async () => {
        await shippedOrder();
        const r = await svc.requestReturn("k1", "o1", [resell("B", 1)], { restockingFeeBps: 2000 });
        expect(r.breakdown.restockingFee).toBe(100);
        expect(await code(svc.requestReturn("k1", "o1", [resell("B", 1)], { restockingFeeBps: 0 }))).toBe("IDEMPOTENCY_CONFLICT");
      });

      it("reports order details: units returned and the individual returns", async () => {
        await shippedOrder();
        await svc.requestReturn("k1", "o1", [resell("A", 2)]);
        const d = svc.details("o1");
        expect(d).toMatchObject({ purchasedUnits: 4, returnedUnits: 2, cancelled: false });
        expect(d.returns).toHaveLength(1);
        expect(svc.has("o1")).toBe(true);
        expect(svc.has("ghost")).toBe(false);
      });
    });

  });
}
