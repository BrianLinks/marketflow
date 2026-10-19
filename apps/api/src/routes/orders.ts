import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { priceAt } from "@marketflow/catalog";
import { multiplyRatio } from "@marketflow/money";
import { type Order, subtotal } from "@marketflow/orders";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { currentUser, idempotencyKey, money, parse } from "../http.js";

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

function present(order: Order) {
  return {
    id: order.id,
    state: order.state,
    currency: order.currency,
    customerId: order.customerId,
    version: order.version,
    lines: order.lines.map((l) => ({ sku: l.sku, qty: l.qty, unitPrice: money(l.unitPrice), lineTotal: money(multiplyRatio(l.unitPrice, l.qty, 1)) })),
    subtotal: money(subtotal(order)),
    paidAmount: order.paidAmount ? money(order.paidAmount) : null,
    refundDue: order.refundDue ? money(order.refundDue) : null,
    history: order.history.map((h) => ({ from: h.from, to: h.to, at: h.at.toISOString() })),
  };
}

export function registerOrderRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { orders, orderRepo, catalog, clock } = services;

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

  app.post("/orders/:id/checkout", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    return present(await orders.checkout(key, (await accessibleOrder(req)).id));
  });

  // Use a fresh Idempotency-Key for each new payment attempt; repeating a key repeats the same outcome.
  app.post("/orders/:id/pay", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    const body = parse(payBody, req.body ?? {});
    return present(await orders.pay(key, (await accessibleOrder(req)).id, body.paymentMethod));
  });

  app.post("/orders/:id/cancel", { config: { access: anyUser } }, async (req) => {
    const key = idempotencyKey(req);
    return present(await orders.cancel(key, (await accessibleOrder(req)).id));
  });

  app.post("/orders/:id/fulfill", { config: { access: staff } }, async (req) => {
    const key = idempotencyKey(req);
    return present(await orders.fulfill(key, (await accessibleOrder(req)).id));
  });
}
