import { z } from "zod";
import { money } from "@marketflow/money";
import type { Order, OrderQuote } from "@marketflow/orders";
import {
  type CartLine,
  type Effect,
  type PricingConfig,
  PricingEngine,
  type PricingResult,
  type Promotion,
} from "@marketflow/pricing";
import type { UsageClaim } from "@marketflow/storage";
import { HttpError } from "./errors.js";
import type { Services } from "./services.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const category = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const target = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  z.strictObject({ kind: z.literal("skus"), skus: z.array(z.string().max(32)).min(1).max(100) }),
  z.strictObject({ kind: z.literal("categories"), categories: z.array(z.string().max(64)).min(1).max(100) }),
]);
const effect = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("percent"), bps: z.number().int(), target }),
  z.strictObject({ type: z.literal("fixed"), amountMinor: z.number().int(), target }),
  z.strictObject({ type: z.literal("bogo"), buyQty: z.number().int(), getQty: z.number().int(), getBps: z.number().int(), target }),
]);
const promotion = z.strictObject({
  id,
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1).max(32).optional(),
  priority: z.number().int().min(-1000).max(1000),
  startsAt: z.iso.datetime().optional(),
  endsAt: z.iso.datetime().optional(),
  exclusive: z.boolean().optional(),
  group: z.string().max(64).optional(),
  maxUses: z.number().int().min(1).optional(),
  maxUsesPerCustomer: z.number().int().min(1).optional(),
  minSubtotalMinor: z.number().int().min(0).optional(),
  /** A paused promotion stays on file (with its history) but is not offered at checkout. Missing means on. */
  enabled: z.boolean().optional(),
  effect,
});
export const promotionSchema = promotion;
/** What an admin supplies when creating or replacing a promotion; the server owns the id. */
export const promotionInput = promotion.omit({ id: true });

/** The store's pricing rules as an admin edits them: plain JSON, amounts in minor units. */
export const settingsSchema = z.strictObject({
  pricesIncludeTax: z.boolean(),
  shippingTaxCategory: category.nullable(),
  taxRules: z.array(z.strictObject({ name: z.string().min(1).max(64), region: z.string().min(1).max(32), category: z.union([category, z.literal("*")]), rateBps: z.number().int() })).max(200),
  shippingMethods: z
    .array(
      z.strictObject({
        id,
        name: z.string().min(1).max(100),
        regions: z.array(z.string().min(1).max(32)).min(1).max(100),
        tiers: z.array(z.strictObject({ upToGrams: z.number().int(), feeMinor: z.number().int() })).min(1).max(50),
        freeOverNetMinor: z.number().int().min(0).optional(),
      }),
    )
    .max(20),
  promotions: z.array(promotion).max(500),
  /** How returns are handled. Optional: without it, 30 days, no restocking fee, shipping refunded with the last unit. */
  returns: z
    .strictObject({
      windowDays: z.number().int().min(0).max(365),
      restockingFeeBps: z.number().int().min(0).max(10000),
      refundShippingOnFullReturn: z.boolean(),
    })
    .optional(),
});
export type PricingSettings = z.infer<typeof settingsSchema>;

/** Out of the box: no tax, no discounts, free shipping everywhere. */
export const defaultSettings = (): PricingSettings => ({
  pricesIncludeTax: false,
  shippingTaxCategory: null,
  taxRules: [],
  shippingMethods: [{ id: "standard", name: "Standard shipping", regions: ["*"], tiers: [{ upToGrams: 100_000_000, feeMinor: 0 }] }],
  promotions: [],
});

function toEffect(e: PricingSettings["promotions"][number]["effect"], currency: string): Effect {
  if (e.type === "percent") return { type: "percent", bps: e.bps, target: e.target };
  if (e.type === "fixed") return { type: "fixed", amount: money(e.amountMinor, currency), target: e.target };
  return { type: "bogo", buyQty: e.buyQty, getQty: e.getQty, getBps: e.getBps, target: e.target };
}

export function toPricingConfig(s: PricingSettings, currency: string, opts: { includeDisabled?: boolean } = {}): PricingConfig {
  return {
    pricesIncludeTax: s.pricesIncludeTax,
    shippingTaxCategory: s.shippingTaxCategory,
    taxRules: s.taxRules,
    shippingMethods: s.shippingMethods.map((m) => ({
      id: m.id,
      name: m.name,
      regions: m.regions,
      tiers: m.tiers.map((t) => ({ upToGrams: t.upToGrams, fee: money(t.feeMinor, currency) })),
      ...(m.freeOverNetMinor === undefined ? {} : { freeOverNet: money(m.freeOverNetMinor, currency) }),
    })),
    promotions: s.promotions.filter((p) => opts.includeDisabled || p.enabled !== false).map(
      (p): Promotion => ({
        id: p.id,
        name: p.name,
        priority: p.priority,
        effect: toEffect(p.effect, currency),
        ...(p.code === undefined ? {} : { code: p.code }),
        ...(p.startsAt === undefined ? {} : { startsAt: new Date(p.startsAt) }),
        ...(p.endsAt === undefined ? {} : { endsAt: new Date(p.endsAt) }),
        ...(p.exclusive === undefined ? {} : { exclusive: p.exclusive }),
        ...(p.group === undefined ? {} : { group: p.group }),
        ...(p.maxUses === undefined ? {} : { maxUses: p.maxUses }),
        ...(p.maxUsesPerCustomer === undefined ? {} : { maxUsesPerCustomer: p.maxUsesPerCustomer }),
        ...(p.minSubtotalMinor === undefined ? {} : { minSubtotal: money(p.minSubtotalMinor, currency) }),
      }),
    ),
  };
}

/** The saved return policy, as the refund service's overrides. */
export function refundPolicyOf(settings: PricingSettings): { returnWindowDays?: number; restockingFeeBps?: number; refundShippingOnFullReturn?: boolean } {
  const r = settings.returns;
  return r ? { returnWindowDays: r.windowDays, restockingFeeBps: r.restockingFeeBps, refundShippingOnFullReturn: r.refundShippingOnFullReturn } : {};
}

export interface PricingBundle {
  readonly settings: PricingSettings;
  readonly config: PricingConfig;
  readonly engine: PricingEngine;
}

/** Builds the engine from the saved settings (or the defaults). Throws if the settings are invalid. */
export function buildPricing(settings: PricingSettings, currency: string): PricingBundle {
  new PricingEngine(toPricingConfig(settings, currency, { includeDisabled: true })); // validates every promotion, even paused ones
  const config = toPricingConfig(settings, currency);
  return { settings, config, engine: new PricingEngine(config) };
}

export async function loadPricing(services: Services, currency: string): Promise<PricingBundle> {
  const stored = await services.settings.get();
  return buildPricing(stored === undefined ? defaultSettings() : settingsSchema.parse(stored), currency);
}

export const checkoutBody = z.strictObject({
  region: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  shippingMethodId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  couponCodes: z.array(z.string().trim().min(1).max(32)).max(5).default([]),
});
export type CheckoutInput = z.output<typeof checkoutBody>;

export interface PricedOrder {
  readonly result: PricingResult;
  readonly quote: OrderQuote;
  readonly claims: UsageClaim[];
}

/**
 * Prices an order from the live catalog (weights, tax categories, availability) and the
 * saved rules. Pure with respect to money and stock: it reserves and claims nothing.
 */
export async function priceOrder(services: Services, currency: string, order: Order, input: CheckoutInput): Promise<PricedOrder> {
  const { config, engine } = await loadPricing(services, currency);
  const customerId = order.customerId ?? "anonymous";

  const lines: CartLine[] = [];
  for (const line of order.lines) {
    const variant = await services.catalog.getVariant(line.sku);
    const product = variant ? await services.catalog.getProduct(variant.productId) : undefined;
    if (!variant || !product?.active) throw new HttpError(409, "ITEM_UNAVAILABLE", `${line.sku} is no longer available`);
    lines.push({
      sku: line.sku,
      qty: line.qty,
      unitPrice: line.unitPrice, // the price the customer saw when adding it
      categoryId: product.categoryId,
      taxCategory: variant.taxCategory,
      weightGrams: variant.weightGrams,
    });
  }

  const usage = await services.usage.counts(config.promotions.map((p) => p.id), customerId, order.id);
  const result = engine.price({
    currency,
    lines,
    couponCodes: input.couponCodes,
    customerId,
    at: services.clock(),
    region: input.region,
    shippingMethodId: input.shippingMethodId,
    usage,
  });

  const quote: OrderQuote = {
    inputs: { region: input.region, shippingMethodId: input.shippingMethodId, couponCodes: [...new Set(input.couponCodes.map((c) => c.trim().toUpperCase()))].sort() },
    taxInclusive: config.pricesIncludeTax,
    lines: result.lines.map((l) => ({ sku: l.sku, qty: l.qty, gross: l.gross, discount: l.discount, net: l.net, tax: l.tax })),
    subtotal: result.subtotal,
    discountTotal: result.discountTotal,
    shipping: result.shipping,
    taxTotal: result.taxTotal,
    total: result.total,
    appliedPromotions: result.appliedPromotions,
    rejectedCodes: result.rejectedCodes,
  };

  const claims: UsageClaim[] = result.appliedPromotions.map((a) => {
    const promo = config.promotions.find((p) => p.id === a.id);
    return {
      promotionId: a.id,
      ...(promo?.maxUses === undefined ? {} : { maxUses: promo.maxUses }),
      ...(promo?.maxUsesPerCustomer === undefined ? {} : { maxUsesPerCustomer: promo.maxUsesPerCustomer }),
    };
  });
  return { result, quote, claims };
}
