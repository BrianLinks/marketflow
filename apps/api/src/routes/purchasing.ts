import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { OutboxMessage, PurchaseOrder } from "@marketflow/storage";
import type { Ctx } from "../app.js";
import { DAY_MS } from "../dates.js";
import { HttpError } from "../errors.js";
import { currentUser, idempotencyKey, parse } from "../http.js";
import { stockWarnings } from "../metrics.js";

const staff = ["staff", "admin"] as const;
const sku = z.string().regex(/^[A-Za-z0-9-]{2,32}$/);
const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const page = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(["ordered", "received", "cancelled"]).optional(),
});
const poBody = z.strictObject({ sku, qty: z.number().int().min(1).max(1_000_000) });
const messageBody = z.strictObject({
  sku,
  recipient: z.string().trim().min(1).max(100).default("Supplier"),
  note: z.string().trim().max(500).optional(),
});

const presentPo = (p: PurchaseOrder) => ({
  id: p.id,
  sku: p.sku,
  qty: p.qty,
  status: p.status,
  createdBy: p.createdBy,
  createdAt: p.createdAt.toISOString(),
  receivedAt: p.receivedAt?.toISOString() ?? null,
});
const presentMessage = (m: OutboxMessage) => ({
  id: m.id,
  kind: m.kind,
  recipient: m.recipient,
  subject: m.subject,
  body: m.body,
  createdBy: m.createdBy,
  createdAt: m.createdAt.toISOString(),
});

const idFrom = (prefix: string, key: string) => `${prefix}_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;

export function registerPurchasingRoutes(app: FastifyInstance, { services }: Ctx): void {
  const { ops, catalog, inventory, analytics, clock } = services;

  async function mustKnow(code: string): Promise<void> {
    if (!(await catalog.getVariant(code))) throw new HttpError(404, "NOT_FOUND", "SKU not found");
  }

  // Stock on its way in. Creating one is safe to repeat with the same Idempotency-Key.
  app.post("/admin/purchase-orders", { config: { access: staff, audit: { action: "purchase.create", subjectType: "purchase_order", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Ordered ${p.qty} × ${p.sku}`, details: (_r, p) => ({ sku: p.sku, qty: p.qty }) } } }, async (req, reply) => {
    const key = idempotencyKey(req);
    const body = parse(poBody, req.body);
    await mustKnow(body.sku);
    const id = idFrom("po", key);
    const existing = await ops.getPurchaseOrder(id);
    if (existing) {
      if (existing.sku !== body.sku || existing.qty !== body.qty) {
        throw new HttpError(409, "IDEMPOTENCY_CONFLICT", `key was used for a different purchase order`);
      }
      return reply.code(200).send(presentPo(existing));
    }
    const po = await ops.createPurchaseOrder({ id, sku: body.sku, qty: body.qty, createdBy: currentUser(req).id, at: clock() });
    return reply.code(201).send(presentPo(po));
  });

  app.get("/admin/purchase-orders", { config: { access: staff } }, async (req) => {
    const q = parse(page, req.query);
    const list = await ops.listPurchaseOrders(q.limit, q.offset, q.status);
    return { purchaseOrders: list.map(presentPo), limit: q.limit, offset: q.offset };
  });

  // Goods arrived: the stock is added once, however many times this is repeated or raced.
  app.post("/admin/purchase-orders/:id/receive", { config: { access: staff, audit: { action: "purchase.receive", subjectType: "purchase_order", subjectId: (_r, p) => p.id, summary: (_r, p) => `Received ${p.qty} × ${p.sku}`, details: (_r, p) => ({ sku: p.sku, qty: p.qty }) } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const po = await ops.getPurchaseOrder(id);
    if (!po) throw new HttpError(404, "NOT_FOUND", "purchase order not found");
    if (po.status === "cancelled") throw new HttpError(409, "INVALID_STATE", "that purchase order was cancelled");
    if (po.status === "received") req.audit.skip = true; // repeating it adds nothing and records nothing
    await inventory.receiveOnce(po.sku, po.qty, `po:${po.id}`); // idempotent by reference, so a retry cannot add it twice
    await ops.markReceived(po.id, clock());
    return presentPo((await ops.getPurchaseOrder(id)) ?? po);
  });

  app.post("/admin/purchase-orders/:id/cancel", { config: { access: staff, audit: { action: "purchase.cancel", subjectType: "purchase_order", subjectId: (_r, p) => p.id, summary: (_r, p) => `Cancelled the order of ${p.qty} × ${p.sku}`, details: (_r, p) => ({ sku: p.sku, qty: p.qty }) } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const po = await ops.getPurchaseOrder(id);
    if (!po) throw new HttpError(404, "NOT_FOUND", "purchase order not found");
    if (po.status === "received") throw new HttpError(409, "INVALID_STATE", "that purchase order was already received");
    if (po.status === "cancelled") req.audit.skip = true;
    await ops.cancelPurchaseOrder(po.id);
    return presentPo((await ops.getPurchaseOrder(id)) ?? po);
  });

  // "Contact supplier": drafts a restock request from the live stock figures and keeps it in the local outbox. Nothing is emailed.
  app.post("/admin/supplier-messages", { config: { access: staff, audit: { action: "supplier.message", subjectType: "outbox_message", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Drafted a message to ${p.recipient}: ${p.subject}` } } }, async (req, reply) => {
    const key = idempotencyKey(req);
    const body = parse(messageBody, req.body);
    await mustKnow(body.sku);
    const id = idFrom("msg", key);
    const existing = await ops.getMessage(id);
    if (existing) return reply.code(200).send(presentMessage(existing));

    const now = clock();
    const rows = (await analytics.stockPosition(now, { from: new Date(now.getTime() - 14 * DAY_MS), to: new Date(now.getTime() + 1) })).filter((r) => r.sku === body.sku);
    const w = stockWarnings(rows, { lookbackDays: 14, thresholdDays: 365, targetDays: 30 })[0];
    const row = rows[0];
    const label = w?.label ?? row?.productName ?? body.sku;
    const lines = [
      `Hello ${body.recipient},`,
      "",
      `We would like to reorder ${label} (${body.sku}).`,
      row ? `Stock on hand: ${row.onHand}, selling about ${w ? w.soldPerDay : 0} per day${w?.daysOfCover != null ? ` (${w.daysOfCover} days of cover)` : ""}.` : "",
      w?.suggestedQty ? `Suggested quantity: ${w.suggestedQty}.` : "",
      body.note ?? "",
      "",
      "Thank you.",
    ].filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== ""));
    const message = await ops.addMessage({
      id,
      kind: "restock-request",
      recipient: body.recipient,
      subject: `Restock request: ${label}`,
      body: lines.join("\n"),
      createdBy: currentUser(req).id,
      at: now,
    });
    return reply.code(201).send(presentMessage(message));
  });

  app.get("/admin/outbox", { config: { access: staff } }, async (req) => {
    const q = parse(page, req.query);
    return { messages: (await ops.listMessages(q.limit, q.offset)).map(presentMessage), limit: q.limit, offset: q.offset };
  });
}
