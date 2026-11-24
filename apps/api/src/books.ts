import { money, type Money, multiplyRatio } from "@marketflow/money";
import type { Order } from "@marketflow/orders";
import type { PaidOrder } from "@marketflow/refunds";

const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);

/**
 * What the buyer actually paid, line by line, taken from the quote fixed at checkout. Refunds are
 * computed from this, so they always match the charge to the cent. Shipping tax is whatever tax is
 * not on the lines.
 */
export function toPaidOrder(order: Order, charged: Money): PaidOrder {
  const zero = money(0, order.currency);
  const q = order.quote;
  if (!q) {
    return {
      orderId: order.id,
      currency: order.currency,
      taxInclusive: false,
      lines: order.lines.map((l) => ({ sku: l.sku, qty: l.qty, net: multiplyRatio(l.unitPrice, l.qty, 1), tax: zero })),
      shipping: zero,
      shippingTax: zero,
      totalPaid: charged,
    };
  }
  return {
    orderId: order.id,
    currency: order.currency,
    taxInclusive: q.taxInclusive,
    lines: q.lines.map((l) => ({ sku: l.sku, qty: l.qty, net: l.net, tax: l.tax })),
    shipping: q.shipping,
    shippingTax: money(q.taxTotal.amount - sum(q.lines.map((l) => l.tax.amount)), order.currency),
    totalPaid: charged,
  };
}
