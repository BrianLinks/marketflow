import { money } from "@marketflow/money";
import type { CartLine, PricingConfig, PricingContext } from "../src/index.js";

export const usd = (n: number) => money(n, "USD");

export const line = (sku: string, qty: number, price: number, extra: Partial<CartLine> = {}): CartLine => ({
  sku,
  qty,
  unitPrice: usd(price),
  categoryId: "general",
  taxCategory: "standard",
  weightGrams: 100,
  ...extra,
});

export const baseConfig: PricingConfig = {
  promotions: [],
  taxRules: [{ name: "VAT", region: "KE", category: "standard", rateBps: 1600 }],
  pricesIncludeTax: false,
  shippingMethods: [
    {
      id: "std",
      name: "Standard",
      regions: ["KE"],
      tiers: [
        { upToGrams: 1000, fee: usd(500) },
        { upToGrams: 5000, fee: usd(900) },
      ],
      freeOverNet: usd(10000),
    },
  ],
  shippingTaxCategory: "standard",
};

export const ctxFor = (lines: CartLine[], extra: Partial<PricingContext> = {}): PricingContext => ({
  currency: "USD",
  lines,
  couponCodes: [],
  customerId: "cust-1",
  at: new Date("2026-06-15T12:00:00Z"),
  region: "KE",
  shippingMethodId: "std",
  usage: {},
  ...extra,
});
