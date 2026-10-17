import { allocate, money, roundHalfEvenDiv } from "@marketflow/money";
import type { CartLine, Effect, Promotion, Rejection, Target } from "./types.js";

const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);

export function matches(line: CartLine, target: Target): boolean {
  switch (target.kind) {
    case "all":
      return true;
    case "skus":
      return target.skus.includes(line.sku);
    case "categories":
      return target.categories.includes(line.categoryId);
  }
}

/** Discount per line in minor units, never more than that line's remaining value. */
export function effectDiscounts(
  effect: Effect,
  lines: readonly CartLine[],
  remaining: readonly number[],
): number[] {
  const out = lines.map(() => 0);
  const hit = lines.map((l) => matches(l, effect.target));
  const left = (i: number): number => remaining[i] ?? 0;

  if (effect.type === "percent") {
    lines.forEach((_, i) => {
      if (hit[i]) out[i] = Number(roundHalfEvenDiv(BigInt(left(i)) * BigInt(effect.bps), 10000n));
    });
  } else if (effect.type === "fixed") {
    const idx = lines.map((_, i) => i).filter((i) => hit[i] && left(i) > 0);
    const total = sum(idx.map(left));
    const discount = Math.min(effect.amount.amount, total);
    if (discount > 0) {
      const parts = allocate(money(discount, effect.amount.currency), idx.map(left));
      idx.forEach((lineIndex, k) => {
        out[lineIndex] = parts[k]?.amount ?? 0;
      });
    }
  } else {
    lines.forEach((line, i) => {
      if (!hit[i]) return;
      const free = Math.floor(line.qty / (effect.buyQty + effect.getQty)) * effect.getQty;
      const raw = roundHalfEvenDiv(BigInt(free) * BigInt(line.unitPrice.amount) * BigInt(effect.getBps), 10000n);
      out[i] = Math.min(Number(raw), left(i));
    });
  }
  return out;
}

export function checkEligibility(
  promo: Promotion,
  ctx: {
    at: Date;
    customerId: string;
    usage: Readonly<Record<string, { readonly total: number; readonly byCustomer: number }>>;
  },
  lines: readonly CartLine[],
  gross: readonly number[],
): Rejection | null {
  const now = ctx.at.getTime();
  if (promo.startsAt && now < promo.startsAt.getTime()) return "not_started";
  if (promo.endsAt && now >= promo.endsAt.getTime()) return "expired";
  const used = ctx.usage[promo.id];
  if (promo.maxUses !== undefined && (used?.total ?? 0) >= promo.maxUses) return "usage_exhausted";
  if (promo.maxUsesPerCustomer !== undefined && (used?.byCustomer ?? 0) >= promo.maxUsesPerCustomer) {
    return "customer_limit_reached";
  }
  if (promo.minSubtotal) {
    const targeted = sum(gross.filter((_, i) => lines[i] && matches(lines[i] as CartLine, promo.effect.target)));
    if (targeted < promo.minSubtotal.amount) return "minimum_not_met";
  }
  return null;
}

export interface AppliedPromotion {
  readonly promo: Promotion;
  readonly discounts: readonly number[];
}

const order = (a: Promotion, b: Promotion): number =>
  b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function applyChain(promos: readonly Promotion[], lines: readonly CartLine[], gross: readonly number[]): AppliedPromotion[] {
  const remaining = [...gross];
  const applied: AppliedPromotion[] = [];
  for (const promo of [...promos].sort(order)) {
    const discounts = effectDiscounts(promo.effect, lines, remaining);
    if (sum(discounts) === 0) continue;
    discounts.forEach((d, i) => {
      remaining[i] = (remaining[i] ?? 0) - d;
    });
    applied.push({ promo, discounts });
  }
  return applied;
}

const totalOf = (applied: readonly AppliedPromotion[]): number => sum(applied.map((a) => sum(a.discounts)));

/**
 * Chooses which eligible promotions apply:
 * 1. In each group, only the promotion with the biggest standalone discount survives.
 * 2. Survivors apply one after another by priority, each on what the previous left.
 * 3. An exclusive promotion applies alone, and only if it beats the stacked total.
 * The result does not depend on the order the promotions were supplied in.
 */
export function selectPromotions(
  eligible: readonly Promotion[],
  lines: readonly CartLine[],
  gross: readonly number[],
): AppliedPromotion[] {
  const stackable = [...eligible].filter((p) => !p.exclusive).sort(order);
  const kept: Promotion[] = [];
  const bestInGroup = new Map<string, { promo: Promotion; total: number }>();
  for (const promo of stackable) {
    if (promo.group === undefined) {
      kept.push(promo);
      continue;
    }
    const total = totalOf(applyChain([promo], lines, gross));
    const current = bestInGroup.get(promo.group);
    if (!current || total > current.total) bestInGroup.set(promo.group, { promo, total });
  }
  kept.push(...[...bestInGroup.values()].map((b) => b.promo));
  const chain = applyChain(kept, lines, gross);

  let best = chain;
  for (const promo of [...eligible].filter((p) => p.exclusive).sort(order)) {
    const alone = applyChain([promo], lines, gross);
    if (totalOf(alone) > totalOf(best)) best = alone;
  }
  return best;
}
