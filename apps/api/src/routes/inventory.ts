import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { parse } from "../http.js";

const skuParam = z.strictObject({ sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/) });
const receiveBody = z.strictObject({ qty: z.number().int().min(1).max(1_000_000), ref: z.string().trim().min(1).max(100) });
const staff = ["staff", "admin"] as const;

export function registerInventoryRoutes(app: FastifyInstance, { services }: Ctx): void {
  const { catalog, inventory } = services;

  async function mustKnow(sku: string): Promise<void> {
    if (!(await catalog.getVariant(sku))) throw new HttpError(404, "NOT_FOUND", "SKU not found");
  }

  app.get("/inventory/:sku", { config: { access: staff } }, async (req) => {
    const { sku } = parse(skuParam, req.params);
    await mustKnow(sku);
    return { sku, ...(await inventory.level(sku)) };
  });

  app.post("/inventory/:sku/receive", { config: { access: staff, audit: { action: "stock.receive", subjectType: "variant", statuses: [201], subjectId: (_r, p) => p.sku, summary: (r, p) => `Added ${(r.body as { qty: number }).qty} × ${p.sku} to stock`, details: (r) => { const b = r.body as { qty: number; ref?: string }; return { qty: b.qty, ref: b.ref }; } } } }, async (req, reply) => {
    const { sku } = parse(skuParam, req.params);
    const body = parse(receiveBody, req.body);
    await mustKnow(sku);
    await inventory.receive(sku, body.qty, body.ref);
    return reply.code(201).send({ sku, ...(await inventory.level(sku)) });
  });
}
