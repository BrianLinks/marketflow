import { allocate, money, multiplyRatio } from "@marketflow/money";
import {
  type PaidOrder,
  type RefundBreakdown,
  RefundError,
  type RefundLine,
  type RefundPolicy,
  type ReturnItem,
} from "./types.js";

export interface OrderProgress {
  /** Units already returned, by SKU. */
  readonly returned: Readonly<Record<string, number>>;
  readonly shippingRefunded: boolean;
}

const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0);
const ones = (n: number): number[] => Array.from({ length: n }, () => 1);

/**
 * Splits a line's amount into equal-as-possible unit shares (earlier units absorb the odd cents)
 * and sums the shares for units [alreadyReturned, alreadyReturned + count).
 * Because the shares always add up to the whole amount, returning every unit
 * in any number of requests refunds exactly what was paid.
 */
function unitSlice(total: number, qty: number, alreadyReturned: number, count: number, currency: string): number {
  const shares = allocate(money(total, currency), ones(qty));
  return sum(shares.slice(alreadyReturned, alreadyReturned + count).map((m) => m.amount));
}

export function calculateRefund(
  order: PaidOrder,
  progress: OrderProgress,
  items: readonly ReturnItem[],
  policy: RefundPolicy,
): RefundBreakdown {
  if (items.length === 0) throw new RefundError("INVALID_INPUT", "no items to return");
  const wanted = new Map<string, number>();
  for (const item of items) {
    if (!Number.isSafeInteger(item.qty) || item.qty <= 0) {
      throw new RefundError("INVALID_INPUT", `${item.sku}: quantity must be a positive integer`);
    }
    wanted.set(item.sku, (wanted.get(item.sku) ?? 0) + item.qty);
  }

  const { currency, taxInclusive } = order;
  const lines: RefundLine[] = [];
  for (const [sku, qty] of wanted) {
    const paid = order.lines.find((l) => l.sku === sku);
    if (!paid) throw new RefundError("INVALID_INPUT", `${sku} was not part of this order`);
    const already = progress.returned[sku] ?? 0;
    if (qty > paid.qty - already) {
      throw new RefundError("OVER_RETURN", `${sku}: only ${paid.qty - already} of ${paid.qty} units can still be returned`);
    }
    const charged = taxInclusive ? paid.net.amount : paid.net.amount + paid.tax.amount;
    const total = unitSlice(charged, paid.qty, already, qty, currency);
    const tax = unitSlice(paid.tax.amount, paid.qty, already, qty, currency);
    lines.push({ sku, qty, goods: total - tax, tax, total });
  }

  const purchased = sum(order.lines.map((l) => l.qty));
  const returnedAfter = sum(order.lines.map((l) => (progress.returned[l.sku] ?? 0) + (wanted.get(l.sku) ?? 0)));
  let shipping: RefundBreakdown["shipping"] = null;
  if (returnedAfter === purchased && policy.refundShippingOnFullReturn && !progress.shippingRefunded) {
    const total = taxInclusive ? order.shipping.amount : order.shipping.amount + order.shippingTax.amount;
    shipping = { goods: total - order.shippingTax.amount, tax: order.shippingTax.amount, total };
  }

  const lineGoods = sum(lines.map((l) => l.goods));
  const goodsTotal = lineGoods + (shipping?.goods ?? 0);
  const taxTotal = sum(lines.map((l) => l.tax)) + (shipping?.tax ?? 0);
  const gross = goodsTotal + taxTotal;
  const restockingFee = multiplyRatio(money(lineGoods, currency), policy.restockingFeeBps, 10000).amount;
  return { currency, lines, shipping, goodsTotal, taxTotal, gross, restockingFee, netRefund: gross - restockingFee };
}
