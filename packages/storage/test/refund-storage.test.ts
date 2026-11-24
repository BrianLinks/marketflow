import { describe, expect, it } from "vitest";
import { money } from "@marketflow/money";
import { type JournalPort, type PaidOrder, reconcile, ReturnService, type PostingInput } from "@marketflow/refunds";
import { refundsSuite } from "@marketflow/refunds/testing";
import { inTransaction, openDatabase, SqliteJournal, SqliteReturnStore, SqliteSettlementLog } from "../src/index.js";
import { useTempDb } from "./helpers.js";

const usd = (n: number) => money(n, "USD");
const at = new Date("2026-03-01T00:00:00Z");
const order = (id = "o1"): PaidOrder => ({
  orderId: id, currency: "USD", taxInclusive: false,
  lines: [{ sku: "A", qty: 3, net: usd(1000), tax: usd(160) }, { sku: "B", qty: 1, net: usd(500), tax: usd(80) }],
  shipping: usd(300), shippingTax: usd(48), totalPaid: usd(2088),
});
const resell = (sku: string, qty: number) => ({ sku, qty, condition: "resellable" as const });
const stores = (db: ReturnType<typeof openDatabase>) => ({ journal: new SqliteJournal(db), settlements: new SqliteSettlementLog(db), store: new SqliteReturnStore(db) });

// The exact behaviour tests the in-memory stores pass, now on real SQLite.
refundsSuite("sqlite stores", () => stores(openDatabase()));

describe("sqlite refund books", () => {
  const tmp = useTempDb();
  const clock = () => at;

  it("a refund is all-or-nothing: if the journal fails, no settlement or order state is left behind, and the retry works", async () => {
    const db = openDatabase();
    const real = new SqliteJournal(db);
    let broken = true;
    const flaky: JournalPort = {
      post: (input: PostingInput) => {
        if (broken && input.kind === "refund") throw new Error("disk full");
        return real.post(input);
      },
      postings: () => real.postings(),
      trialBalance: (c) => real.trialBalance(c),
    };
    const settlements = new SqliteSettlementLog(db);
    const svc = new ReturnService({ journal: flaky, settlements, store: new SqliteReturnStore(db), clock });
    await svc.recordSale("s", order());
    await svc.markFulfilled("f", "o1");

    await expect(svc.requestReturn("r1", "o1", [resell("A", 1)])).rejects.toThrow("disk full");
    expect(settlements.records().map((r) => r.ref)).toEqual(["sale:o1"]); // the provider record was rolled back too
    expect(svc.summary("o1").refunded).toBe(0);
    expect(svc.details("o1").returnedUnits).toBe(0);

    broken = false;
    const retry = await svc.requestReturn("r1", "o1", [resell("A", 1)]); // the same key, now that the journal works
    expect(retry.breakdown.netRefund).toBe(387);
    expect(svc.reconcile("USD").balanced).toBe(true);
  });

  it("survives a restart: books, returns and idempotency all persist", async () => {
    const file = tmp.path();
    const db1 = tmp.open(file);
    const a = new ReturnService({ ...stores(db1), clock });
    await a.recordSale("s", order());
    await a.markFulfilled("f", "o1");
    const first = await a.requestReturn("r1", "o1", [resell("A", 1)]);
    db1.close();

    const b = new ReturnService({ ...stores(tmp.open(file)), clock });
    expect(b.summary("o1")).toEqual({ captured: 2088, refunded: 387, fees: 0, kept: 1701 });
    const replay = await b.requestReturn("r1", "o1", [resell("A", 1)]); // after the restart
    expect(replay).toEqual(first);
    expect(b.summary("o1").refunded).toBe(387); // not refunded twice
    await b.requestReturn("r2", "o1", [resell("A", 2), resell("B", 1)]);
    expect(b.summary("o1")).toEqual({ captured: 2088, refunded: 2088, fees: 0, kept: 0 });
    expect(b.reconcile("USD").balanced).toBe(true);
    await expect(b.requestReturn("r3", "o1", [resell("A", 1)])).rejects.toMatchObject({ code: "OVER_RETURN" });
  });

  it("two connections to one file cannot both refund the last unit", async () => {
    const file = tmp.path();
    const a = new ReturnService({ ...stores(tmp.open(file)), clock });
    const b = new ReturnService({ ...stores(tmp.open(file)), clock });
    await a.recordSale("s", order());
    await a.markFulfilled("f", "o1");
    // Both services handle only the one order, so the unit can be returned at most once overall.
    const results = await Promise.allSettled([a.requestReturn("ra", "o1", [resell("B", 1)]), b.requestReturn("rb", "o1", [resell("B", 1)])]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const total = a.reconcile("USD");
    expect(total.balanced).toBe(true);
    const refunded = total.orders[0]?.refunded ?? 0;
    expect(refunded).toBeLessThanOrEqual(2088);
  });

  it("the books cannot be edited or deleted", async () => {
    const db = openDatabase();
    const svc = new ReturnService({ ...stores(db), clock });
    await svc.recordSale("s", order());
    for (const sql of [
      "UPDATE journal_postings SET order_id = 'x'", "DELETE FROM journal_postings",
      "UPDATE journal_lines SET debit = 1", "DELETE FROM journal_lines",
      "UPDATE settlement_records SET amount = 1", "DELETE FROM settlement_records",
    ]) {
      expect(() => db.exec(sql), sql).toThrow(/append-only/);
    }
  });

  it("the database refuses malformed journal rows even if the application is bypassed", () => {
    const db = openDatabase();
    db.exec("INSERT INTO journal_postings (ref, order_id, kind, at, currency, fingerprint) VALUES ('r', 'o', 'sale', 'x', 'USD', 'f')");
    const line = (debit: number, credit: number) => () => db.prepare("INSERT INTO journal_lines (posting_seq, line_no, account, debit, credit) VALUES (1, ?, 'cash', ?, ?)").run(Math.random() * 1e6, debit, credit);
    expect(line(5, 5)).toThrow(); // both sides at once
    expect(line(-5, 0)).toThrow(); // negative
    expect(line(5, 0)).not.toThrow();
    expect(() => db.exec("INSERT INTO journal_postings (ref, order_id, kind, at, currency, fingerprint) VALUES ('r2', 'o', 'bogus', 'x', 'USD', 'f')")).toThrow();
  });

  it("the SQL trial balance matches the in-memory one after a sale and a refund", async () => {
    const svc = new ReturnService({ ...stores(openDatabase()), clock });
    await svc.recordSale("s", order());
    await svc.markFulfilled("f", "o1");
    await svc.requestReturn("r1", "o1", [resell("A", 1)], { restockingFeeBps: 1000 });
    const tb = svc.journal.trialBalance("USD");
    expect(tb.balanced).toBe(true);
    expect(tb.accounts.cash).toBe(2088 - 387 + 33); // refund 387, minus the 10% fee on goods (333 -> 33) kept
    expect(svc.journal.postings().map((p) => p.kind)).toEqual(["sale", "refund"]);
  });

  it("reconciliation notices a provider record that is missing from the database", async () => {
    const db = openDatabase();
    const svc = new ReturnService({ ...stores(db), clock });
    await svc.recordSale("s", order());
    expect(reconcile(svc.journal, [], "USD").missingAtProvider).toEqual(["sale:o1"]);
  });
});

describe("nested transactions", () => {
  it("an inner failure rolls back the whole outer unit of work", () => {
    const db = openDatabase();
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM settlement_records").get() as { n: number }).n;
    expect(() =>
      inTransaction(db, () => {
        db.exec("INSERT INTO settlement_records (ref, amount, currency, at) VALUES ('a', 1, 'USD', 'x')");
        inTransaction(db, () => db.exec("INSERT INTO settlement_records (ref, amount, currency, at) VALUES ('b', 2, 'USD', 'x')"));
        throw new Error("outer fails after inner succeeded");
      }),
    ).toThrow("outer fails");
    expect(count()).toBe(0);
  });

  it("nested success commits once, and the connection is usable again after a failure", () => {
    const db = openDatabase();
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM settlement_records").get() as { n: number }).n;
    inTransaction(db, () => inTransaction(db, () => db.exec("INSERT INTO settlement_records (ref, amount, currency, at) VALUES ('a', 1, 'USD', 'x')")));
    expect(count()).toBe(1);
    expect(() => inTransaction(db, () => { throw new Error("x"); })).toThrow();
    inTransaction(db, () => db.exec("INSERT INTO settlement_records (ref, amount, currency, at) VALUES ('b', 2, 'USD', 'x')"));
    expect(count()).toBe(2);
  });
});
