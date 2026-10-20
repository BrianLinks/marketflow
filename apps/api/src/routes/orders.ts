import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { priceAt } from "@marketflow/catalog";
import { multiplyRatio } from "@marketflow/money";
import { type Order, type OrderQuote, subtotal } from "@marketflow/orders";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { currentUser, idempotencyKey, money, parse } from "../http.js";
import { checkoutBody, priceOrder } from "../pricing.js";

const orderId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
// Routes with extra path parameters (like :sku) share this, so it only looks at `id`.
const idParam = z.object({ id: orderId });
const itemParam = z.object({ id: orderId, sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/) });
// The client chooses what and how many. Prices never come from the client.
const addItemBody = z.strictObject({ sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/), qty: z.number().int().min(1).max(1000) });
const payBody = z.strictObject({ paymentMethod: z.string().min(1).max(64).optional() });
const page = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20), offset: z.coerce.number().int().min(0).default(0) });
const anyUser = ["customer", "staff", "admin"] as const;
const staff = ["staff", "admin"] as const;

function presentQuote(q: OrderQuote) {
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

function present(order: Order) {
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

export function registerOrderRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { orders, orderRepo, catalog, usage, clock } = services;

  /**
   * Loads an order the caller is allowed to touch. A customer asking for someone else's order
   * gets the same "not found" as for an order that does not exist, so ids cannot be probed.
   */
  async function accessibleOrder(req: FastifyRequest): Promise<Order> {
    const { id } = parse(idParam, req.params);
    const user = currentUser(req);
    const order = await orders.get(id);
    if (!order || (user.role === "customer" && order.customerId !== user.id)) {
      throw new HttpError(404, "NOT_FOUND", "order not found");
    }
    return order;
  }

  app.post("/orders", { config: { access: anyUser } }, async (req, reply) => {
    const key = idempotencyKey(req);
    // Derived from the key, so a retry lands on the same order and clients cannot choose ids.
    const orderId = `ord_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    const order = await orders.createCart(key, orderId, config.storeCurrency, currentUser(req).id);
    return reply.code(201).send(present(order));
  });

  app.get("/orders", { config: { access: anyUser } }, async (req) => {
    const { limit, offset } = parse(page, req.query);
    const user = currentUser(req);
    const list = user.role === "customer" ? await orderRepo.listByCustomer(user.id, limit, offset) : await orderRepo.listAll(limit, offset);
    return { orders: list.map(present), limit, offset };
  });

  app.get("/orders/:id", { config: { access: anyUser } }, async (req) => present(await accessibleOrder(req)));

  app.post("/orders/:id/items", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const order = await accessibleOrder(req);
    const body = parse(addItemBody, req.body);
    const variant = await catalog.getVariant(body.sku);
    const product = variant ? await catalog.getProduct(variant.productId) : undefined;
    if (!variant || !product?.active) throw new HttpError(404, "NOT_FOUND", "that item is not available");
    const price = priceAt(variant, clock());
    if (!price) throw new HttpError(409, "NO_PRICE", "that item has no price in effect yet");
    return present(await orders.addItem(key, order.id, body.sku, body.qty, price));
  });

  app.delete("/orders/:id/items/:sku", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const { sku } = parse(itemParam, req.params);
    const order = await accessibleOrder(req);
    return present(await orders.removeItem(key, order.id, sku));
  });

  // A price preview. Reserves nothing and claims no coupon use.
  app.post("/orders/:id/quote", { config: { access: anyUser } }, async (req) => {
    const order = await accessibleOrder(req);
    const input = parse(checkoutBody, req.body);
    if (order.state !== "cart") throw new HttpError(409, "NOT_EDITABLE", `order is ${order.state}; see its quote on the order itself`);
    const { quote } = await priceOrder(services, config.storeCurrency, order, input);
    return presentQuote(quote);
  });

  /**
   * Fixes the price and reserves the stock. Order of events: price it, claim coupon uses
   * (atomic, so the last use goes to exactly one buyer), then reserve stock. If stock fails,
   * the coupon uses are given back.
   */
  app.post("/orders/:id/checkout", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const order = await accessibleOrder(req);
    const input = parse(checkoutBody, req.body);

    // Already checked out: only a replay of the same request may return the original. Nothing is re-priced or re-claimed.
    if (order.state !== "cart") return present(await orders.checkout(key, order.id, order.quote));

    const { quote, claims } = await priceOrder(services, config.storeCurrency, order, input);
    const customerId = order.customerId ?? "anonymous";
    if (!(await usage.claim(order.id, customerId, claims, clock()))) {
      throw new HttpError(409, "COUPON_UNAVAILABLE", "a coupon was just used up; check the price again");
    }
    try {
      return present(await orders.checkout(key, order.id, quote));
    } catch (error) {
      // Give the uses back only if the order really is still a cart; a concurrent winner keeps its claims.
      if ((await orders.get(order.id))?.state === "cart") await usage.release(order.id);
      throw error;
    }
  });

  // Use a fresh Idempotency-Key for each new payment attempt; repeating a key repeats the same outcome.
  app.post("/orders/:id/pay", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const body = parse(payBody, req.body ?? {});
    return present(await orders.pay(key, (await accessibleOrder(req)).id, body.paymentMethod));
  });

  app.post("/orders/:id/cancel", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const cancelled = await orders.cancel(key, (await accessibleOrder(req)).id);
    await usage.release(cancelled.id); // the coupon uses this order held go back to the pool
    return present(cancelled);
  });

  app.post("/orders/:id/fulfill", { config: { access: staff } }, async (req) => {
    const key = idempotencyKey(req);
    return present(await orders.fulfill(key, (await accessibleOrder(req)).id));
  });
}
