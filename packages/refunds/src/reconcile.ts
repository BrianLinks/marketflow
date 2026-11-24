import type { JournalPort } from "./journal.js";
import type { SettlementRecord } from "./settlement.js";

export interface ReconciliationReport {
  readonly currency: string;
  /** True only when every check below passes. */
  readonly balanced: boolean;
  readonly trialBalanceBalanced: boolean;
  readonly cashInJournal: number;
  readonly cashAtProvider: number;
  readonly matched: number;
  readonly missingAtProvider: readonly string[];
  readonly missingInJournal: readonly string[];
  readonly amountMismatches: readonly { ref: string; journal: number; provider: number }[];
  readonly orders: readonly { orderId: string; captured: number; refunded: number; kept: number }[];
  readonly problems: readonly string[];
}

/**
 * Checks the books three ways:
 * 1. debits equal credits across the whole journal;
 * 2. every cash movement in the journal matches the provider's settlement record, and vice versa;
 * 3. no order has been refunded more cash than it captured.
 */
export function reconcile(journal: JournalPort, settlements: readonly SettlementRecord[], currency: string): ReconciliationReport {
  const problems: string[] = [];
  const trial = journal.trialBalance(currency);
  if (!trial.balanced) problems.push(`debits ${trial.totalDebits} do not equal credits ${trial.totalCredits}`);

  const journalCash = new Map<string, number>();
  const perOrder = new Map<string, { captured: number; refunded: number }>();
  for (const p of journal.postings()) {
    if (p.currency !== currency) continue;
    const cash = p.lines.filter((l) => l.account === "cash").reduce((s, l) => s + l.debit - l.credit, 0);
    journalCash.set(p.ref, cash);
    const row = perOrder.get(p.orderId) ?? { captured: 0, refunded: 0 };
    if (cash > 0) row.captured += cash;
    else row.refunded += -cash;
    perOrder.set(p.orderId, row);
  }

  const provider = new Map(settlements.filter((s) => s.currency === currency).map((s) => [s.ref, s.amount] as const));
  const missingAtProvider = [...journalCash.keys()].filter((ref) => !provider.has(ref));
  const missingInJournal = [...provider.keys()].filter((ref) => !journalCash.has(ref));
  const amountMismatches = [...journalCash]
    .filter(([ref, amount]) => provider.has(ref) && provider.get(ref) !== amount)
    .map(([ref, amount]) => ({ ref, journal: amount, provider: provider.get(ref) as number }));
  for (const ref of missingAtProvider) problems.push(`${ref}: in journal but not in provider settlement`);
  for (const ref of missingInJournal) problems.push(`${ref}: in provider settlement but not in journal`);
  for (const m of amountMismatches) problems.push(`${m.ref}: journal ${m.journal} vs provider ${m.provider}`);

  const orders = [...perOrder].map(([orderId, r]) => ({ orderId, ...r, kept: r.captured - r.refunded }));
  for (const o of orders) if (o.kept < 0) problems.push(`${o.orderId}: refunded ${o.refunded} but only captured ${o.captured}`);

  const cashInJournal = [...journalCash.values()].reduce((s, x) => s + x, 0);
  const cashAtProvider = [...provider.values()].reduce((s, x) => s + x, 0);
  if (cashInJournal !== cashAtProvider) problems.push(`cash in journal ${cashInJournal} != provider ${cashAtProvider}`);

  return {
    currency,
    balanced: problems.length === 0,
    trialBalanceBalanced: trial.balanced,
    cashInJournal,
    cashAtProvider,
    matched: [...journalCash.keys()].filter((r) => provider.has(r) && provider.get(r) === journalCash.get(r)).length,
    missingAtProvider,
    missingInJournal,
    amountMismatches,
    orders,
    problems,
  };
}
