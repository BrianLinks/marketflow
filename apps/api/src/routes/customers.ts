import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CustomerSummary } from "@marketflow/storage";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { money, parse } from "../http.js";
import { segmentOf, type SegmentKey } from "../metrics.js";
import { idParam, present } from "../order-view.js";

const staff = ["staff", "admin"] as const;

const listQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  segment: z.enum(["none", "first", "repeat", "loyal"]).optional(),
  sort: z.enum(["recent", "spend", "orders", "name"]).default("recent"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

// Which paid-order counts belong to each group (the same grouping as the dashboard's Customer Segments card).
const RANGE: Record<SegmentKey, { minPaid: number; maxPaid?: number }> = {
  none: { minPaid: 0, maxPaid: 0 },
  first: { minPaid: 1, maxPaid: 1 },
  repeat: { minPaid: 2, maxPaid: 3 },
  loyal: { minPaid: 4 },
};

export function registerCustomerRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { analytics, orderRepo } = services;
  const currency = config.storeCurrency;

  const view = (c: CustomerSummary) => ({
    id: c.id,
    email: c.email,
    joinedAt: c.joinedAt.toISOString(),
    paidOrders: c.paidOrders,
    lastPaidAt: c.lastPaidAt?.toISOString() ?? null,
    spend: money({ amount: c.spend, currency }),
    segment: segmentOf(c.paidOrders),
  });

  app.get("/admin/customers", { config: { access: staff } }, async (req) => {
    const q = parse(listQuery, req.query);
    const range = q.segment ? RANGE[q.segment] : undefined;
    const { rows, total } = await analytics.customerSummaries({
      currency,
      sort: q.sort,
      limit: q.limit,
      offset: q.offset,
      ...(q.search ? { search: q.search } : {}),
      ...(range ? { minPaid: range.minPaid, ...(range.maxPaid === undefined ? {} : { maxPaid: range.maxPaid }) } : {}),
    });
    return { customers: rows.map(view), total, limit: q.limit, offset: q.offset };
  });

  // One customer with their orders, newest first. Staff accounts are not customers and are not found here.
  app.get("/admin/customers/:id", { config: { access: staff } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { rows } = await analytics.customerSummaries({ currency, id, sort: "recent", limit: 1, offset: 0 });
    const customer = rows[0];
    if (!customer) throw new HttpError(404, "NOT_FOUND", "customer not found");
    const SHOWN = 50;
    const found = await orderRepo.search({ customerId: id, limit: SHOWN + 1, offset: 0 }); // one extra, to know whether there are more
    const orders = found.slice(0, SHOWN);
    return {
      customer: view(customer),
      moreOrders: found.length > SHOWN,
      orders: orders.map((o) => {
        const p = present(o);
        return { id: o.id, state: o.state, payable: p.payable, items: o.lines.reduce((n, l) => n + l.qty, 0), placedAt: o.history[0]?.at.toISOString() ?? null };
      }),
    };
  });
}
