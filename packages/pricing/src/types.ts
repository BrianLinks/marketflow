import type { Money } from "@marketflow/money";

export type PricingErrorCode =
  | "EMPTY_CART"
  | "INVALID_INPUT"
  | "INVALID_PROMOTION"
  | "INVALID_CONFIG"
  | "SHIPPING_UNAVAILABLE";

export class PricingError extends Error {
  constructor(
    readonly code: PricingErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface CartLine {
  readonly sku: string;
  readonly qty: number;
  readonly unitPrice: Money;
  readonly categoryId: string;
  readonly taxCategory: string;
  readonly weightGrams: number;
}

export type Target =
  | { readonly kind: "all" }
  | { readonly kind: "skus"; readonly skus: readonly string[] }
  | { readonly kind: "categories"; readonly categories: readonly string[] };

/** All percentages are integer basis points: 1000 = 10.00%. */
export type Effect =
  | { readonly type: "percent"; readonly bps: number; readonly target: Target }
  | { readonly type: "fixed"; readonly amount: Money; readonly target: Target }
  | {
      readonly type: "bogo"; // buy `buyQty`, get `getQty` more of the same SKU at `getBps` off
      readonly buyQty: number;
      readonly getQty: number;
      readonly getBps: number;
      readonly target: Target;
    };

export interface Promotion {
  readonly id: string;
  readonly name: string;
  /** Present: the shopper must enter this code. Absent: applies automatically. */
  readonly code?: string;
  /** Higher runs first when promotions stack. */
  readonly priority: number;
  readonly startsAt?: Date; // inclusive
  readonly endsAt?: Date; // exclusive
  readonly effect: Effect;
  /** Does not combine with anything: it wins only if it beats the best stacked total. */
  readonly exclusive?: boolean;
  /** Within one group only the best promotion applies. */
  readonly group?: string;
  readonly maxUses?: number;
  readonly maxUsesPerCustomer?: number;
  readonly minSubtotal?: Money;
}

export type Rejection =
  | "unknown_code"
  | "not_started"
  | "expired"
  | "usage_exhausted"
  | "customer_limit_reached"
  | "minimum_not_met"
  | "not_applied";

export interface TaxRule {
  readonly name: string;
  readonly region: string;
  /** A tax category such as "standard" or "reduced", or "*" for all. */
  readonly category: string;
  readonly rateBps: number;
}

export interface ShippingTier {
  readonly upToGrams: number;
  readonly fee: Money;
}

export interface ShippingMethod {
  readonly id: string;
  readonly name: string;
  readonly regions: readonly string[];
  readonly tiers: readonly ShippingTier[];
  /** Shipping is free once the discounted merchandise total reaches this amount. */
  readonly freeOverNet?: Money;
}

export interface PricingConfig {
  readonly promotions: readonly Promotion[];
  readonly taxRules: readonly TaxRule[];
  /** True: shelf prices already contain tax. False: tax is added on top. */
  readonly pricesIncludeTax: boolean;
  readonly shippingMethods: readonly ShippingMethod[];
  /** Tax category applied to shipping, or null if shipping is not taxed. */
  readonly shippingTaxCategory: string | null;
}

export interface PricingContext {
  readonly currency: string;
  readonly lines: readonly CartLine[];
  readonly couponCodes: readonly string[];
  readonly customerId: string;
  readonly at: Date;
  readonly region: string;
  readonly shippingMethodId: string;
  /** Prior redemptions, supplied by the caller (the engine itself is pure). */
  readonly usage: Readonly<Record<string, { readonly total: number; readonly byCustomer: number }>>;
}

export interface PricedLine {
  readonly sku: string;
  readonly qty: number;
  readonly gross: Money;
  readonly discount: Money;
  readonly net: Money;
  readonly tax: Money;
}

export interface PricingResult {
  readonly currency: string;
  readonly lines: readonly PricedLine[];
  readonly subtotal: Money;
  readonly discountTotal: Money;
  readonly shipping: Money;
  readonly taxTotal: Money;
  readonly taxBreakdown: readonly { readonly name: string; readonly amount: Money }[];
  /** Amount the buyer pays. Includes tax in both pricing modes. */
  readonly total: Money;
  readonly appliedPromotions: readonly { readonly id: string; readonly name: string; readonly discount: Money }[];
  readonly rejectedCodes: readonly { readonly code: string; readonly reason: Rejection }[];
}
