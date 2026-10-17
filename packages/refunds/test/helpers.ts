import { money } from "@marketflow/money";
import type { PaidOrder } from "../src/index.js";

export const usd = (n: number) => money(n, "USD");

/** 3 x A at net 1000 (tax 160) + 1 x B at net 500 (tax 80), shipping 300 (tax 48). Tax added on top. */
export const exclusiveOrder = (orderId = "o1"): PaidOrder => ({
  orderId,
  currency: "USD",
  taxInclusive: false,
  lines: [
    { sku: "A", qty: 3, net: usd(1000), tax: usd(160) },
    { sku: "B", qty: 1, net: usd(500), tax: usd(80) },
  ],
  shipping: usd(300),
  shippingTax: usd(48),
  // 1160 + 580 + 348
  totalPaid: usd(2088),
});

/** Same goods, but prices already contain tax. */
export const inclusiveOrder = (orderId = "o2"): PaidOrder => ({
  orderId,
  currency: "USD",
  taxInclusive: true,
  lines: [
    { sku: "A", qty: 3, net: usd(1160), tax: usd(160) },
    { sku: "B", qty: 1, net: usd(580), tax: usd(80) },
  ],
  shipping: usd(348),
  shippingTax: usd(48),
  totalPaid: usd(2088),
});
