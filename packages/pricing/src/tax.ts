import { allocate, money, multiplyRatio } from "@marketflow/money";
import type { TaxRule } from "./types.js";

export interface TaxPart {
  readonly name: string;
  readonly amount: number;
}

export function applicableRules(rules: readonly TaxRule[], region: string, category: string): TaxRule[] {
  return rules.filter((r) => r.region === region && (r.category === category || r.category === "*"));
}

/**
 * Tax on `base` minor units.
 * Exclusive: each rule is rounded half-even on its own and added on top.
 * Inclusive: the combined tax inside the price is computed once, then split across
 * the rules by rate so the parts sum exactly to it.
 */
export function computeTax(rules: readonly TaxRule[], base: number, inclusive: boolean, currency: string): TaxPart[] {
  if (rules.length === 0 || base <= 0) return rules.map((r) => ({ name: r.name, amount: 0 }));
  const amount = money(base, currency);
  if (!inclusive) {
    return rules.map((r) => ({ name: r.name, amount: multiplyRatio(amount, r.rateBps, 10000).amount }));
  }
  const combined = rules.reduce((s, r) => s + r.rateBps, 0);
  if (combined === 0) return rules.map((r) => ({ name: r.name, amount: 0 }));
  const total = multiplyRatio(amount, combined, 10000 + combined);
  const parts = allocate(total, rules.map((r) => r.rateBps));
  return rules.map((r, i) => ({ name: r.name, amount: parts[i]?.amount ?? 0 }));
}
