import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RefundBreakdown, ReturnRecord } from "@marketflow/refunds";
import type { Ctx } from "../app.js";
import { idempotencyKey, money, parse } from "../http.js";
import { loadAccessibleOrder, present } from "../order-view.js";
import { loadPricing, refundPolicyOf } from "../pricing.js";

const returnBody = z.strictObject({
  items: z
    .array(
      z.strictObject({
        sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/),
        qty: z.number().int().min(1).max(1000),
        condition: z.enum(["resellable", "damaged"]),
      }),
    )
    .min(1)
    .max(50),
});
const anyUser = ["customer", "staff", "admin"] as const;
const staff = ["staff", "admin"] as const;

function presentBreakdown(b: RefundBreakdown) {
  const m = (n: number) => money({ amount: n, currency: b.currency });
  return {
    lines: b.lines.map((l) => ({ sku: l.sku, qty: l.qty, goods: m(l.goods), tax: m(l.tax), total: m(l.total) })),
    shipping: b.shipping ? { goods: m(b.shipping.goods), tax: m(b.shipping.tax), total: m(b.shipping.total) } : null,
    goodsTotal: m(b.goodsTotal),
    taxTotal: m(b.taxTotal),
    gross: m(b.gross),
    restockingFee: m(b.restockingFee),
    netRefund: m(b.netRefund),
  };
}

const presentReturn = (r: ReturnRecord) => ({
  id: r.id,
  orderId: r.orderId,
  at: r.at.toISOString(),
  items: r.items,
  ...presentBreakdown(r.breakdown),
});

export function registerReturnRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { orders, returns } = services;

  /**
   * Staff process a return once the goods are in hand. The refund, the books, the provider record and
   * the restock all follow from this one request, and repeating it with the same key changes nothing.
   */
  app.post("/orders/:id/returns", { config: { access: staff } }, async (req, reply) => {
    const key = idempotencyKey(req);
    const order = await loadAccessibleOrder(orders, req);
    const { items } = parse(returnBody, req.body);
    const { settings } = await loadPricing(services, config.storeCurrency);
    const record = await returns.requestReturn(key, order.id, items, refundPolicyOf(settings));

    // Once every unit is back, the order itself becomes "returned".
    const details = returns.details(order.id);
    const fresh = (await orders.get(order.id)) ?? order;
    const latest =
      details.returnedUnits === details.purchasedUnits && fresh.state === "fulfilled"
        ? await orders.markReturned(`returned:${order.id}`, order.id)
        : fresh;
    return reply.code(201).send({ return: presentReturn(record), order: present(latest) });
  });

  // What was charged, what has been refunded, and what the shop kept. Customers see their own orders only.
  app.get("/orders/:id/refunds", { config: { access: anyUser } }, async (req) => {
    const order = await loadAccessibleOrder(orders, req);
    const m = (n: number) => money({ amount: n, currency: order.currency });
    if (!returns.has(order.id)) {
      return { orderId: order.id, captured: m(0), refunded: m(0), fees: m(0), kept: m(0), purchasedUnits: 0, returnedUnits: 0, returns: [] };
    }
    const s = returns.summary(order.id);
    const d = returns.details(order.id);
    return {
      orderId: order.id,
      captured: m(s.captured),
      refunded: m(s.refunded),
      fees: m(s.fees),
      kept: m(s.kept),
      purchasedUnits: d.purchasedUnits,
      returnedUnits: d.returnedUnits,
      cancelled: d.cancelled,
      returns: d.returns.map(presentReturn),
    };
  });

  // Do the books, the payment provider and every order agree? Lists exactly what does not.
  app.get("/admin/reconciliation", { config: { access: staff } }, async () => {
    const currency = config.storeCurrency;
    const report = returns.reconcile(currency);
    const trial = returns.journal.trialBalance(currency);
    return { ...report, accounts: trial.accounts, totalDebits: trial.totalDebits, totalCredits: trial.totalCredits };
  });
}
