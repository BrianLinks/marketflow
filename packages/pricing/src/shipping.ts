import { type Money } from "@marketflow/money";
import { PricingError, type ShippingMethod } from "./types.js";

/** A method listing the region "*" ships everywhere. */
export function shippingFee(method: ShippingMethod, region: string, totalGrams: number, netTotal: number): Money {
  if (!method.regions.includes(region) && !method.regions.includes("*")) {
    throw new PricingError("SHIPPING_UNAVAILABLE", `${method.name} does not ship to ${region}`);
  }
  const tier = method.tiers.find((t) => totalGrams <= t.upToGrams);
  if (!tier) {
    throw new PricingError("SHIPPING_UNAVAILABLE", `${method.name} cannot carry ${totalGrams} g`);
  }
  if (method.freeOverNet && netTotal >= method.freeOverNet.amount) {
    return { amount: 0, currency: tier.fee.currency };
  }
  return tier.fee;
}
