import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../app.js";
import { addMonths, DAY_MS, monthKey, parseMonth, startOfDay, startOfMonth } from "../dates.js";
import { HttpError } from "../errors.js";
import { money, parse } from "../http.js";
import { customerSegments, fillMonth, pctChange, ratePct, stockLevels, stockWarnings } from "../metrics.js";

const staff = ["staff", "admin"] as const;
// Stock is "low" when it would run out within this many days at the recent selling rate, judged on this many days of sales.
const THRESHOLD_DAYS = 14;
const LOOKBACK_DAYS = 14;
const TARGET_DAYS = 30;

const monthQuery = z.strictObject({ month: z.string().optional() });
const daysQuery = z.strictObject({ days: z.coerce.number().int().min(1).max(90).default(7) });
const warningsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(5),
  thresholdDays: z.coerce.number().int().min(1).max(365).default(THRESHOLD_DAYS),
});

export function registerDashboardRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { analytics, clock } = services;
  const currency = config.storeCurrency;
  const m = (amount: number) => money({ amount, currency });
  const upTo = (d: Date) => new Date(d.getTime() + 1); // a range ends before its `to`, so include "right now"

  async function warnings(now: Date, thresholdDays: number) {
    const rows = await analytics.stockPosition(now, { from: new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS), to: upTo(now) });
    return stockWarnings(rows, { lookbackDays: LOOKBACK_DAYS, thresholdDays, targetDays: TARGET_DAYS });
  }

  // The four cards at the top of the dashboard.
  app.get("/admin/analytics/kpis", { config: { access: staff } }, async () => {
    const now = clock();
    const monthStart = startOfMonth(now);
    const prevStart = addMonths(monthStart, -1);
    const elapsed = now.getTime() - monthStart.getTime();
    // Compare like with like: this month so far against the same number of days last month.
    const samePeriodEnd = new Date(Math.min(prevStart.getTime() + elapsed, monthStart.getTime()));

    const [thisMonth, lastSamePeriod, lastMonthTotal, counts, states, createdToday, low] = await Promise.all([
      analytics.netSales({ from: monthStart, to: upTo(now) }, currency),
      analytics.netSales({ from: prevStart, to: upTo(samePeriodEnd) }, currency),
      analytics.netSales({ from: prevStart, to: monthStart }, currency),
      analytics.catalogCounts(),
      analytics.orderCountsByState(),
      analytics.ordersCreated({ from: startOfDay(now), to: upTo(now) }),
      warnings(now, THRESHOLD_DAYS),
    ]);
    return {
      updatedAt: now.toISOString(),
      productsLive: { value: counts.liveProducts, skus: counts.liveVariants },
      lowStock: { count: low.length, outOfStock: low.filter((w) => w.severity === "out").length, thresholdDays: THRESHOLD_DAYS },
      monthlyRevenue: {
        amount: m(thisMonth),
        previousSamePeriod: m(lastSamePeriod),
        previousMonthTotal: m(lastMonthTotal),
        changePct: pctChange(thisMonth, lastSamePeriod),
      },
      ordersAwaiting: { count: states.paid ?? 0, newToday: createdToday },
    };
  });

  // Net sales for each day of a month: cash in minus cash refunded.
  app.get("/admin/analytics/sales-trend", { config: { access: staff } }, async (req) => {
    const q = parse(monthQuery, req.query);
    const monthStart = q.month === undefined ? startOfMonth(clock()) : parseMonth(q.month);
    if (!monthStart) throw new HttpError(400, "VALIDATION_FAILED", "month must look like 2026-06");
    const daily = await analytics.dailySales({ from: monthStart, to: addMonths(monthStart, 1) }, currency);
    const days = fillMonth(monthStart, daily);
    return {
      month: monthKey(monthStart),
      previousMonth: monthKey(addMonths(monthStart, -1)),
      nextMonth: monthKey(addMonths(monthStart, 1)),
      days: days.map((d) => ({ date: d.date, net: m(d.net), orders: d.orders })),
      total: m(days.reduce((s, d) => s + d.net, 0)),
      orders: days.reduce((s, d) => s + d.orders, 0),
    };
  });

  // How promotions and checkout performed over the last N days, against the N days before that.
  app.get("/admin/analytics/promotions", { config: { access: staff } }, async (req) => {
    const { days } = parse(daysQuery, req.query);
    const now = clock();
    const end = upTo(now);
    const start = new Date(now.getTime() - days * DAY_MS);
    const prevStart = new Date(start.getTime() - days * DAY_MS);
    const [cur, prev] = await Promise.all([
      analytics.promotionStats({ from: start, to: end }, currency),
      analytics.promotionStats({ from: prevStart, to: start }, currency),
    ]);
    const stats = (s: typeof cur) => ({
      couponUsageRate: ratePct(s.promoOrders, s.paidOrders),
      conversionRate: ratePct(s.cartsPaid, s.cartsCreated),
      promoRevenue: s.promoRevenue,
      avgDiscount: s.promoOrders === 0 ? 0 : Math.round(s.discounts / s.promoOrders),
    });
    const c = stats(cur);
    const p = stats(prev);
    return {
      days,
      couponUsage: { ratePct: c.couponUsageRate, promoOrders: cur.promoOrders, paidOrders: cur.paidOrders, changePct: pctChange(c.couponUsageRate ?? 0, p.couponUsageRate ?? 0) },
      conversion: { ratePct: c.conversionRate, cartsPaid: cur.cartsPaid, cartsCreated: cur.cartsCreated, changePct: pctChange(c.conversionRate ?? 0, p.conversionRate ?? 0) },
      revenue: { amount: m(c.promoRevenue), orders: cur.promoOrders, changePct: pctChange(c.promoRevenue, p.promoRevenue) },
      avgDiscount: { amount: m(c.avgDiscount), changePct: pctChange(c.avgDiscount, p.avgDiscount) },
    };
  });

  app.get("/admin/analytics/inventory-warnings", { config: { access: staff } }, async (req) => {
    const q = parse(warningsQuery, req.query);
    const all = await warnings(clock(), q.thresholdDays);
    return { thresholdDays: q.thresholdDays, lookbackDays: LOOKBACK_DAYS, targetDays: TARGET_DAYS, total: all.length, items: all.slice(0, q.limit) };
  });

  // Every live SKU with its stock position, for the Inventory page.
  app.get("/admin/stock", { config: { access: staff } }, async () => {
    const now = clock();
    const rows = await analytics.stockPosition(now, { from: new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS), to: upTo(now) });
    return { thresholdDays: THRESHOLD_DAYS, lookbackDays: LOOKBACK_DAYS, items: stockLevels(rows, { lookbackDays: LOOKBACK_DAYS, thresholdDays: THRESHOLD_DAYS, targetDays: TARGET_DAYS }) };
  });

  app.get("/admin/analytics/customer-segments", { config: { access: staff } }, async () => {
    const customers = await analytics.customers();
    return { total: customers.length, segments: customerSegments(customers, clock()) };
  });
}
