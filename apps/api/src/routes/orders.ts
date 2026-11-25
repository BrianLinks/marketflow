import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { priceAt } from "@marketflow/catalog";
import { multiplyRatio } from "@marketflow/money";
import { type Order, type OrderQuote, subtotal } from "@marketflow/orders";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { currentUser, idempotencyKey, money, parse } from "../http.js";
import { loadAccessibleOrder, present, presentQuote } from "../order-view.js";
import { checkoutBody, priceOrder } from "../pricing.js";
import { checkoutOrder } from "../workflows.js";

const orderId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const itemParam = z.object({ id: orderId, sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/) });
// The client chooses what and how many. Prices never come from the client.
const addItemBody = z.strictObject({ sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/), qty: z.number().int().min(1).max(1000) });
const payBody = z.strictObject({ paymentMethod: z.string().min(1).max(64).optional() });
const page = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  state: z.enum(["cart", "reserved", "paid", "fulfilled", "cancelled", "returned"]).optional(),
});
const anyUser = ["customer", "staff", "admin"] as const;
const staff = ["staff", "admin"] as const;

export function registerOrderRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { orders, orderRepo, catalog, usage, clock } = services;

  const accessibleOrder = (req: FastifyRequest) => loadAccessibleOrder(orders, req);

  app.post("/orders", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req, reply) => {
    const key = idempotencyKey(req);
    // Derived from the key, so a retry lands on the same order and clients cannot choose ids.
    const orderId = `ord_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    const order = await orders.createCart(key, orderId, config.storeCurrency, currentUser(req).id);
    return reply.code(201).send(present(order));
  });

  app.get("/orders", { config: { access: anyUser } }, async (req) => {
    const { limit, offset, state } = parse(page, req.query);
    const user = currentUser(req);
    const list = await orderRepo.search({
      ...(user.role === "customer" ? { customerId: user.id } : {}),
      ...(state === undefined ? {} : { state }),
      limit,
      offset,
    });
    // Staff see who each order belongs to.
    const owners = user.role === "customer" ? undefined : await services.users.findByIds(list.flatMap((o) => (o.customerId ? [o.customerId] : [])));
    return {
      orders: list.map((o) => ({ ...present(o), ...(owners ? { customerEmail: owners.get(o.customerId ?? "")?.email ?? null } : {}) })),
      limit,
      offset,
    };
  });

  app.get("/orders/:id", { config: { access: anyUser } }, async (req) => {
    const order = await accessibleOrder(req);
    if (currentUser(req).role === "customer") return present(order);
    // Staff also see whose order it is.
    const owner = order.customerId ? await services.users.findById(order.customerId) : undefined;
    return { ...present(order), customerEmail: owner?.email ?? null };
  });

  app.post("/orders/:id/items", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req) => {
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

  app.delete("/orders/:id/items/:sku", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req) => {
    const key = idempotencyKey(req);
    const { sku } = parse(itemParam, req.params);
    const order = await accessibleOrder(req);
    return present(await orders.removeItem(key, order.id, sku));
  });

  // A price preview. Reserves nothing and claims no coupon use.
  app.post("/orders/:id/quote", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req) => {
    const order = await accessibleOrder(req);
    const input = parse(checkoutBody, req.body);
    if (order.state !== "cart") throw new HttpError(409, "NOT_EDITABLE", `order is ${order.state}; see its quote on the order itself`);
    const { quote } = await priceOrder(services, config.storeCurrency, order, input);
    return presentQuote(quote);
  });

  app.post("/orders/:id/checkout", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req) => {
    const key = idempotencyKey(req);
    const order = await accessibleOrder(req);
    const input = parse(checkoutBody, req.body);
    return present(await checkoutOrder(services, config.storeCurrency, order, key, input));
  });

  // Use a fresh Idempotency-Key for each new payment attempt; repeating a key repeats the same outcome.
  app.post("/orders/:id/pay", { config: { access: anyUser, noAudit: "a shopper's own actions on their own cart and payment" } }, async (req) => {
    const key = idempotencyKey(req);
    const body = parse(payBody, req.body ?? {});
    return present(await orders.pay(key, (await accessibleOrder(req)).id, body.paymentMethod));
  });

  app.post("/orders/:id/cancel", { config: { access: anyUser, audit: { action: "order.cancel", subjectType: "order", subjectId: (_r, p) => p.id, summary: (_r, p) => `Cancelled order ${String(p.id).slice(-8)}`, details: (_r, p) => ({ refundDue: p.refundDue ?? null }) } } }, async (req) => {
    const key = idempotencyKey(req);
    const cancelled = await orders.cancel(key, (await accessibleOrder(req)).id);
    await usage.release(cancelled.id); // the coupon uses this order held go back to the pool
    return present(cancelled);
  });

  app.post("/orders/:id/fulfill", { config: { access: staff, audit: { action: "order.ship", subjectType: "order", subjectId: (_r, p) => p.id, summary: (_r, p) => `Shipped order ${String(p.id).slice(-8)}` } } }, async (req) => {
    const key = idempotencyKey(req);
    return present(await orders.fulfill(key, (await accessibleOrder(req)).id));
  });
}
