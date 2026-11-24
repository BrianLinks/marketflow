import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { multiplyRatio } from "@marketflow/money";
import { type Order, type OrderQuote, type OrderService, subtotal } from "@marketflow/orders";
import { HttpError } from "./errors.js";
import { currentUser, money, parse } from "./http.js";

// Routes with extra path parameters (like :sku) share this, so it only looks at `id`.
export const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

export function presentQuote(q: OrderQuote) {
  return {
    inputs: q.inputs,
    taxInclusive: q.taxInclusive,
    subtotal: money(q.subtotal),
    discountTotal: money(q.discountTotal),
    shipping: money(q.shipping),
    taxTotal: money(q.taxTotal),
    total: money(q.total),
    lines: q.lines.map((l) => ({ sku: l.sku, qty: l.qty, gross: money(l.gross), discount: money(l.discount), net: money(l.net), tax: money(l.tax) })),
    appliedPromotions: q.appliedPromotions.map((p) => ({ id: p.id, name: p.name, discount: money(p.discount) })),
    rejectedCodes: q.rejectedCodes,
  };
}

export function present(order: Order) {
  return {
    id: order.id,
    state: order.state,
    currency: order.currency,
    customerId: order.customerId,
    version: order.version,
    lines: order.lines.map((l) => ({ sku: l.sku, qty: l.qty, unitPrice: money(l.unitPrice), lineTotal: money(multiplyRatio(l.unitPrice, l.qty, 1)) })),
    subtotal: money(subtotal(order)),
    quote: order.quote ? presentQuote(order.quote) : null,
    payable: money(order.quote ? order.quote.total : subtotal(order)),
    paidAmount: order.paidAmount ? money(order.paidAmount) : null,
    refundDue: order.refundDue ? money(order.refundDue) : null,
    history: order.history.map((h) => ({ from: h.from, to: h.to, at: h.at.toISOString() })),
  };
}

/**
 * Loads an order the caller is allowed to touch. A customer asking for someone else's order
 * gets the same "not found" as for an order that does not exist, so ids cannot be probed.
 */
export async function loadAccessibleOrder(orders: OrderService, req: FastifyRequest): Promise<Order> {
  const { id } = parse(idParam, req.params);
  const user = currentUser(req);
  const order = await orders.get(id);
  if (!order || (user.role === "customer" && order.customerId !== user.id)) {
    throw new HttpError(404, "NOT_FOUND", "order not found");
  }
  return order;
}
