import type { Order } from "@marketflow/orders";
import type { ReturnItem, ReturnRecord } from "@marketflow/refunds";
import { HttpError } from "./errors.js";
import { type CheckoutInput, loadPricing, priceOrder, refundPolicyOf } from "./pricing.js";
import type { Services } from "./services.js";

/**
 * Fixes the price and reserves the stock. Order of events: price it, claim coupon uses (atomic, so the
 * last use goes to exactly one buyer), then reserve stock. If stock fails, the coupon uses are given back.
 */
export async function checkoutOrder(services: Services, currency: string, order: Order, key: string, input: CheckoutInput): Promise<Order> {
  const { orders, usage, clock } = services;

  // Already checked out: only a replay of the same request may return the original. Nothing is re-priced or re-claimed.
  if (order.state !== "cart") return orders.checkout(key, order.id, order.quote);

  const { quote, claims } = await priceOrder(services, currency, order, input);
  const customerId = order.customerId ?? "anonymous";
  if (!(await usage.claim(order.id, customerId, claims, clock()))) {
    throw new HttpError(409, "COUPON_UNAVAILABLE", "a coupon was just used up; check the price again");
  }
  try {
    return await orders.checkout(key, order.id, quote);
  } catch (error) {
    // Give the uses back only if the order really is still a cart; a concurrent winner keeps its claims.
    if ((await orders.get(order.id))?.state === "cart") await usage.release(order.id);
    throw error;
  }
}

/** Refunds some or all units, restocks the resellable ones, and marks the order returned once nothing is left. */
export async function processReturn(
  services: Services,
  currency: string,
  order: Order,
  key: string,
  items: readonly ReturnItem[],
): Promise<{ record: ReturnRecord; order: Order }> {
  const { orders, returns } = services;
  const { settings } = await loadPricing(services, currency);
  const record = await returns.requestReturn(key, order.id, items, refundPolicyOf(settings));
  const details = returns.details(order.id);
  const fresh = (await orders.get(order.id)) ?? order;
  const latest =
    details.returnedUnits === details.purchasedUnits && fresh.state === "fulfilled"
      ? await orders.markReturned(`returned:${order.id}`, order.id)
      : fresh;
  return { record, order: latest };
}
