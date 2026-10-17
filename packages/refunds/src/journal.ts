import { RefundError } from "./types.js";

export interface JournalLine {
  readonly account: string;
  readonly debit: number;
  readonly credit: number;
}

export type PostingKind = "sale" | "refund" | "cancellation";

export interface PostingInput {
  /** Unique reference; posting twice with the same reference and content is a no-op. */
  readonly ref: string;
  readonly orderId: string;
  readonly kind: PostingKind;
  readonly at: Date;
  readonly currency: string;
  readonly lines: readonly JournalLine[];
}

export interface Posting extends PostingInput {
  readonly seq: number;
}

export interface TrialBalance {
  readonly accounts: Readonly<Record<string, number>>; // debit minus credit
  readonly totalDebits: number;
  readonly totalCredits: number;
  readonly balanced: boolean;
}

const fingerprint = (p: PostingInput): string =>
  JSON.stringify([p.orderId, p.kind, p.currency, p.lines.map((l) => [l.account, l.debit, l.credit])]);

/** Append-only double-entry journal. Every posting must balance, or it is refused. */
export class Journal {
  private readonly entries: Posting[] = [];
  private readonly byRef = new Map<string, Posting>();

  post(input: PostingInput): Posting {
    const existing = this.byRef.get(input.ref);
    if (existing) {
      if (fingerprint(existing) !== fingerprint(input)) {
        throw new RefundError("IDEMPOTENCY_CONFLICT", `posting ${input.ref} already exists with different content`);
      }
      return existing;
    }
    if (input.lines.length < 2) throw new RefundError("UNBALANCED_POSTING", "a posting needs at least two lines");
    let debits = 0;
    let credits = 0;
    for (const l of input.lines) {
      if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit) || l.debit < 0 || l.credit < 0) {
        throw new RefundError("UNBALANCED_POSTING", `${l.account}: amounts must be non-negative integers`);
      }
      if (l.debit > 0 && l.credit > 0) {
        throw new RefundError("UNBALANCED_POSTING", `${l.account}: a line is either a debit or a credit`);
      }
      debits += l.debit;
      credits += l.credit;
    }
    if (debits !== credits) {
      throw new RefundError("UNBALANCED_POSTING", `debits ${debits} do not equal credits ${credits}`);
    }
    const posting: Posting = { ...input, lines: input.lines.map((l) => ({ ...l })), seq: this.entries.length + 1 };
    this.entries.push(posting);
    this.byRef.set(input.ref, posting);
    return posting;
  }

  postings(): readonly Posting[] {
    return this.entries;
  }

  trialBalance(currency: string): TrialBalance {
    const accounts: Record<string, number> = {};
    let totalDebits = 0;
    let totalCredits = 0;
    for (const p of this.entries) {
      if (p.currency !== currency) continue;
      for (const l of p.lines) {
        accounts[l.account] = (accounts[l.account] ?? 0) + l.debit - l.credit;
        totalDebits += l.debit;
        totalCredits += l.credit;
      }
    }
    return { accounts, totalDebits, totalCredits, balanced: totalDebits === totalCredits };
  }
}
