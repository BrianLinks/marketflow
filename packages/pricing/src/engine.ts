import { add, money, type Money, multiplyRatio, subtract } from "@marketflow/money";
import { checkEligibility, selectPromotions } from "./promotions.js";
import { shippingFee } from "./shipping.js";
import { applicableRules, computeTax } from "./tax.js";
import {
  type PricedLine,
  type PricingConfig,
  type PricingContext,
  PricingError,
  type PricingResult,
  type Promotion,
  type Rejection,
} from "./types.js";

const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);
const normCode = (c: string): string => c.trim().toUpperCase();
const isInt = (n: number, min: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isSafeInteger(n) && n >= min && n <= max;

function validateConfig(config: PricingConfig): void {
  const bad = (code: "INVALID_PROMOTION" | "INVALID_CONFIG", msg: string): never => {
    throw new PricingError(code, msg);
  };
  const ids = new Set<string>();
  const codes = new Set<string>();
  for (const p of config.promotions) {
    if (ids.has(p.id)) bad("INVALID_PROMOTION", `duplicate promotion id ${p.id}`);
    ids.add(p.id);
    if (p.code !== undefined) {
      if (!normCode(p.code)) bad("INVALID_PROMOTION", `${p.id}: blank code`);
      if (codes.has(normCode(p.code))) bad("INVALID_PROMOTION", `duplicate code ${p.code}`);
      codes.add(normCode(p.code));
    }
    if (p.startsAt && p.endsAt && p.startsAt.getTime() >= p.endsAt.getTime()) {
      bad("INVALID_PROMOTION", `${p.id}: startsAt must be before endsAt`);
    }
    if (p.maxUses !== undefined && !isInt(p.maxUses, 1)) bad("INVALID_PROMOTION", `${p.id}: bad maxUses`);
    if (p.maxUsesPerCustomer !== undefined && !isInt(p.maxUsesPerCustomer, 1)) {
      bad("INVALID_PROMOTION", `${p.id}: bad maxUsesPerCustomer`);
    }
    const e = p.effect;
    if (e.type === "percent" && !isInt(e.bps, 1, 10000)) bad("INVALID_PROMOTION", `${p.id}: bps must be 1-10000`);
    if (e.type === "fixed" && !isInt(e.amount.amount, 1)) bad("INVALID_PROMOTION", `${p.id}: fixed amount must be positive`);
    if (e.type === "bogo" && !(isInt(e.buyQty, 1) && isInt(e.getQty, 1) && isInt(e.getBps, 1, 10000))) {
      bad("INVALID_PROMOTION", `${p.id}: bad BOGO settings`);
    }
  }
  for (const r of config.taxRules) {
    if (!isInt(r.rateBps, 0, 10000)) bad("INVALID_CONFIG", `tax rule ${r.name}: rateBps must be 0-10000`);
  }
  for (const m of config.shippingMethods) {
    let prev = 0;
    for (const t of m.tiers) {
      if (!isInt(t.upToGrams, 1) || t.upToGrams <= prev) bad("INVALID_CONFIG", `${m.id}: tiers must ascend`);
      if (t.fee.amount < 0) bad("INVALID_CONFIG", `${m.id}: negative fee`);
      prev = t.upToGrams;
    }
  }
}

export class PricingEngine {
  constructor(private readonly config: PricingConfig) {
    validateConfig(config);
  }

  /** Pure: the same input always gives the same result. */
  price(ctx: PricingContext): PricingResult {
    const { currency, lines } = ctx;
    if (lines.length === 0) throw new PricingError("EMPTY_CART", "cart is empty");
    for (const l of lines) {
      if (!isInt(l.qty, 1)) throw new PricingError("INVALID_INPUT", `${l.sku}: quantity must be a positive integer`);
      if (!isInt(l.weightGrams, 0)) throw new PricingError("INVALID_INPUT", `${l.sku}: weight must be a non-negative integer`);
      if (l.unitPrice.currency !== currency || l.unitPrice.amount < 0) {
        throw new PricingError("INVALID_INPUT", `${l.sku}: price must be non-negative ${currency}`);
      }
    }

    const gross = lines.map((l) => multiplyRatio(l.unitPrice, l.qty, 1).amount);
    const subtotal = sum(gross);

    // ---- promotions ----
    const rejected: { code: string; reason: Rejection }[] = [];
    const eligible: Promotion[] = [];
    const couponPromos = new Map<string, Promotion>();
    for (const p of this.config.promotions) if (p.code !== undefined) couponPromos.set(normCode(p.code), p);
    const requested = new Map(ctx.couponCodes.map((c) => [normCode(c), c.trim()] as const));
    const requestedPromoIds = new Set<string>();

    for (const [norm, original] of requested) {
      const promo = couponPromos.get(norm);
      if (!promo) {
        rejected.push({ code: original, reason: "unknown_code" });
        continue;
      }
      const reason = checkEligibility(promo, ctx, lines, gross);
      if (reason) rejected.push({ code: original, reason });
      else {
        eligible.push(promo);
        requestedPromoIds.add(promo.id);
      }
    }
    for (const p of this.config.promotions) {
      if (p.code === undefined && checkEligibility(p, ctx, lines, gross) === null) eligible.push(p);
    }

    const selected = selectPromotions(eligible, lines, gross);
    const selectedIds = new Set(selected.map((s) => s.promo.id));
    for (const [norm, original] of requested) {
      const promo = couponPromos.get(norm);
      if (promo && requestedPromoIds.has(promo.id) && !selectedIds.has(promo.id)) {
        rejected.push({ code: original, reason: "not_applied" });
      }
    }

    const discounts = lines.map((_, i) => sum(selected.map((s) => s.discounts[i] ?? 0)));
    const net = gross.map((g, i) => g - (discounts[i] ?? 0));
    const netTotal = sum(net);

    // ---- shipping ----
    const method = this.config.shippingMethods.find((m) => m.id === ctx.shippingMethodId);
    if (!method) throw new PricingError("SHIPPING_UNAVAILABLE", `unknown shipping method ${ctx.shippingMethodId}`);
    const grams = sum(lines.map((l) => l.qty * l.weightGrams));
    const shipping = shippingFee(method, ctx.region, grams, netTotal);

    // ---- tax ----
    const inclusive = this.config.pricesIncludeTax;
    const breakdown = new Map<string, number>();
    const addTax = (parts: { name: string; amount: number }[]): number => {
      let total = 0;
      for (const p of parts) {
        breakdown.set(p.name, (breakdown.get(p.name) ?? 0) + p.amount);
        total += p.amount;
      }
      return total;
    };
    const lineTax = lines.map((l, i) =>
      addTax(computeTax(applicableRules(this.config.taxRules, ctx.region, l.taxCategory), net[i] ?? 0, inclusive, currency)),
    );
    const shippingTax =
      this.config.shippingTaxCategory === null
        ? 0
        : addTax(
            computeTax(
              applicableRules(this.config.taxRules, ctx.region, this.config.shippingTaxCategory),
              shipping.amount,
              inclusive,
              currency,
            ),
          );
    const taxTotal = sum(lineTax) + shippingTax;

    const m = (n: number): Money => money(n, currency);
    const pricedLines: PricedLine[] = lines.map((l, i) => ({
      sku: l.sku,
      qty: l.qty,
      gross: m(gross[i] ?? 0),
      discount: m(discounts[i] ?? 0),
      net: m(net[i] ?? 0),
      tax: m(lineTax[i] ?? 0),
    }));

    let total = add(subtract(m(subtotal), m(sum(discounts))), shipping);
    if (!inclusive) total = add(total, m(taxTotal));

    return {
      currency,
      lines: pricedLines,
      subtotal: m(subtotal),
      discountTotal: m(sum(discounts)),
      shipping,
      taxTotal: m(taxTotal),
      taxBreakdown: [...breakdown].map(([name, amount]) => ({ name, amount: m(amount) })),
      total,
      appliedPromotions: selected.map((s) => ({ id: s.promo.id, name: s.promo.name, discount: m(sum(s.discounts)) })),
      rejectedCodes: rejected,
    };
  }
}
