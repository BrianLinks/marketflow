import type { DatabaseSync } from "node:sqlite";
import { money } from "@marketflow/money";
import {
  type OrderBooks,
  type PaidOrder,
  type Posting,
  type PostingInput,
  postingFingerprint,
  RefundError,
  type ReturnRecord,
  type ReturnStore,
  type SettlementPort,
  type SettlementRecord,
  type StoredRequest,
  type JournalPort,
  type TrialBalance,
  validatePosting,
} from "@marketflow/refunds";
import { inTransaction } from "./transaction.js";

type Row = Record<string, unknown>;

/** The double-entry journal on SQLite. Append-only: the database refuses edits and deletes. */
export class SqliteJournal implements JournalPort {
  private readonly find;
  private readonly insertPosting;
  private readonly insertLine;
  private readonly linesOf;
  private readonly allPostings;
  private readonly allLines;
  private readonly sums;

  constructor(private readonly db: DatabaseSync) {
    this.find = db.prepare("SELECT * FROM journal_postings WHERE ref = ?");
    this.insertPosting = db.prepare("INSERT INTO journal_postings (ref, order_id, kind, at, currency, fingerprint) VALUES (?, ?, ?, ?, ?, ?)");
    this.insertLine = db.prepare("INSERT INTO journal_lines (posting_seq, line_no, account, debit, credit) VALUES (?, ?, ?, ?, ?)");
    this.linesOf = db.prepare("SELECT account, debit, credit FROM journal_lines WHERE posting_seq = ? ORDER BY line_no");
    this.allPostings = db.prepare("SELECT * FROM journal_postings ORDER BY seq");
    this.allLines = db.prepare("SELECT posting_seq, account, debit, credit FROM journal_lines ORDER BY posting_seq, line_no");
    this.sums = db.prepare(
      `SELECT l.account AS account, SUM(l.debit) AS d, SUM(l.credit) AS c
       FROM journal_lines l JOIN journal_postings p ON p.seq = l.posting_seq
       WHERE p.currency = ? GROUP BY l.account`,
    );
  }

  private toPosting(row: Row, lines: Row[]): Posting {
    return {
      seq: Number(row.seq),
      ref: String(row.ref),
      orderId: String(row.order_id),
      kind: row.kind as Posting["kind"],
      at: new Date(String(row.at)),
      currency: String(row.currency),
      lines: lines.map((l) => ({ account: String(l.account), debit: Number(l.debit), credit: Number(l.credit) })),
    };
  }

  post(input: PostingInput): Posting {
    return inTransaction(this.db, () => {
      const existing = this.find.get(input.ref);
      if (existing) {
        if (String(existing.fingerprint) !== postingFingerprint(input)) {
          throw new RefundError("IDEMPOTENCY_CONFLICT", `posting ${input.ref} already exists with different content`);
        }
        return this.toPosting(existing, this.linesOf.all(Number(existing.seq)));
      }
      validatePosting(input);
      const info = this.insertPosting.run(input.ref, input.orderId, input.kind, input.at.toISOString(), input.currency, postingFingerprint(input));
      const seq = Number(info.lastInsertRowid);
      input.lines.forEach((l, i) => this.insertLine.run(seq, i, l.account, l.debit, l.credit));
      return { ...input, lines: input.lines.map((l) => ({ ...l })), seq };
    });
  }

  postings(): readonly Posting[] {
    const bySeq = new Map<number, Row[]>();
    for (const l of this.allLines.all()) {
      const list = bySeq.get(Number(l.posting_seq)) ?? [];
      list.push(l);
      bySeq.set(Number(l.posting_seq), list);
    }
    return this.allPostings.all().map((p) => this.toPosting(p, bySeq.get(Number(p.seq)) ?? []));
  }

  trialBalance(currency: string): TrialBalance {
    const accounts: Record<string, number> = {};
    let totalDebits = 0;
    let totalCredits = 0;
    for (const r of this.sums.all(currency)) {
      accounts[String(r.account)] = Number(r.d) - Number(r.c);
      totalDebits += Number(r.d);
      totalCredits += Number(r.c);
    }
    return { accounts, totalDebits, totalCredits, balanced: totalDebits === totalCredits };
  }
}

/** The payment provider's settlement report on SQLite. Idempotent by reference, append-only. */
export class SqliteSettlementLog implements SettlementPort {
  private readonly find;
  private readonly insert;
  private readonly all;

  constructor(private readonly db: DatabaseSync) {
    this.find = db.prepare("SELECT * FROM settlement_records WHERE ref = ?");
    this.insert = db.prepare("INSERT INTO settlement_records (ref, amount, currency, at) VALUES (?, ?, ?, ?)");
    this.all = db.prepare("SELECT * FROM settlement_records ORDER BY rowid");
  }

  private toRecord(r: Row): SettlementRecord {
    return { ref: String(r.ref), amount: Number(r.amount), currency: String(r.currency), at: new Date(String(r.at)) };
  }

  append(record: SettlementRecord): SettlementRecord {
    return inTransaction(this.db, () => {
      const existing = this.find.get(record.ref);
      if (existing) {
        if (Number(existing.amount) !== record.amount || String(existing.currency) !== record.currency) {
          throw new RefundError("IDEMPOTENCY_CONFLICT", `settlement ${record.ref} already exists with a different amount`);
        }
        return this.toRecord(existing);
      }
      this.insert.run(record.ref, record.amount, record.currency, record.at.toISOString());
      return record;
    });
  }

  records(): readonly SettlementRecord[] {
    return this.all.all().map((r) => this.toRecord(r));
  }
}

interface RawMoney {
  amount: number;
  currency: string;
}
const m = (x: RawMoney) => money(x.amount, x.currency);

type RawReturn = Omit<ReturnRecord, "at"> & { at: string };
const reviveReturn = (r: RawReturn): ReturnRecord => ({ ...r, at: new Date(r.at) });

type RawBooks = Omit<OrderBooks, "paid" | "fulfilledAt" | "returns"> & {
  paid: Omit<PaidOrder, "lines" | "shipping" | "shippingTax" | "totalPaid"> & {
    lines: Array<{ sku: string; qty: number; net: RawMoney; tax: RawMoney }>;
    shipping: RawMoney;
    shippingTax: RawMoney;
    totalPaid: RawMoney;
  };
  fulfilledAt: string | null;
  returns: RawReturn[];
};

function reviveBooks(body: string): OrderBooks {
  const raw = JSON.parse(body) as RawBooks;
  return {
    ...raw,
    paid: {
      ...raw.paid,
      lines: raw.paid.lines.map((l) => ({ ...l, net: m(l.net), tax: m(l.tax) })),
      shipping: m(raw.paid.shipping),
      shippingTax: m(raw.paid.shippingTax),
      totalPaid: m(raw.paid.totalPaid),
    },
    fulfilledAt: raw.fulfilledAt ? new Date(raw.fulfilledAt) : null,
    returns: raw.returns.map(reviveReturn),
  };
}

/** Per-order refund state and the record of requests already handled, on SQLite. */
export class SqliteReturnStore implements ReturnStore {
  private readonly selectBooks;
  private readonly upsertBooks;
  private readonly selectRequest;
  private readonly insertRequest;

  constructor(private readonly db: DatabaseSync) {
    this.selectBooks = db.prepare("SELECT body FROM return_books WHERE order_id = ?");
    this.upsertBooks = db.prepare("INSERT INTO return_books (order_id, body) VALUES (?, ?) ON CONFLICT (order_id) DO UPDATE SET body = excluded.body");
    this.selectRequest = db.prepare("SELECT fingerprint, result FROM return_requests WHERE key = ?");
    this.insertRequest = db.prepare("INSERT INTO return_requests (key, fingerprint, result) VALUES (?, ?, ?)");
  }

  getBooks(orderId: string): OrderBooks | undefined {
    const row = this.selectBooks.get(orderId) as { body: string } | undefined;
    return row ? reviveBooks(row.body) : undefined;
  }

  saveBooks(orderId: string, books: OrderBooks): void {
    this.upsertBooks.run(orderId, JSON.stringify(books));
  }

  getRequest(key: string): StoredRequest | undefined {
    const row = this.selectRequest.get(key) as { fingerprint: string; result: string | null } | undefined;
    if (!row) return undefined;
    return { fingerprint: row.fingerprint, result: row.result === null ? null : reviveReturn(JSON.parse(row.result) as RawReturn) };
  }

  saveRequest(key: string, request: StoredRequest): void {
    this.insertRequest.run(key, request.fingerprint, request.result === null ? null : JSON.stringify(request.result));
  }

  atomically<T>(fn: () => T): T {
    return inTransaction(this.db, fn);
  }
}
