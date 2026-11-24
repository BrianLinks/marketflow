import type { CustomerRow, DailySales, StockRow } from "@marketflow/storage";
import { addMonths, DAY_MS, daysInMonth, isoDay } from "./dates.js";

/** Relative change as a percentage with one decimal, or null when there is nothing to compare against. */
export function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** A ratio as a percentage with one decimal, or null when the denominator is zero. */
export function ratePct(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((part / whole) * 1000) / 10;
}

export interface SalesDay {
  readonly date: string;
  readonly net: number;
  readonly orders: number;
}

/** One entry for every day of the month, with zeros for days that had no sales. */
export function fillMonth(monthStart: Date, daily: readonly DailySales[]): SalesDay[] {
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const days: SalesDay[] = [];
  for (let i = 0; i < daysInMonth(monthStart); i++) {
    const date = isoDay(new Date(monthStart.getTime() + i * DAY_MS));
    const d = byDay.get(date);
    days.push({ date, net: d?.net ?? 0, orders: d?.orders ?? 0 });
  }
  return days;
}

export const nextMonth = (monthStart: Date): Date => addMonths(monthStart, 1);

export type Severity = "out" | "critical" | "low";
export type StockStatus = Severity | "ok";

export interface StockWarning {
  readonly sku: string;
  readonly name: string;
  readonly label: string;
  readonly onHand: number;
  readonly reserved: number;
  readonly available: number;
  readonly onOrder: number;
  readonly soldPerDay: number;
  readonly daysOfCover: number | null;
  /** How full the "bar" is: days of cover as a share of the warning threshold, 0 to 100. */
  readonly coverPct: number;
  readonly severity: StockStatus;
  /** Units to order to reach `targetDays` of cover, counting what is already on order; null if there are no recent sales to go on. */
  readonly suggestedQty: number | null;
}

export interface WarningOptions {
  readonly lookbackDays: number;
  readonly thresholdDays: number;
  readonly targetDays: number;
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** Every live SKU with its stock position and days of cover; `severity` is "ok" for stock that needs no attention. */
export function stockLevels(rows: readonly StockRow[], opts: WarningOptions): StockWarning[] {
  return rows.map((r) => {
    const available = Math.max(0, r.onHand - r.reserved);
    const velocity = r.sold / opts.lookbackDays;
    const cover = velocity > 0 ? available / velocity : null;
    const isOut = available <= 0;
    const needsAttention = isOut || (cover !== null && cover < opts.thresholdDays);
    const attrs = Object.values(r.attributes).join(" · ");
    return {
      sku: r.sku,
      name: r.productName,
      label: attrs ? `${r.productName} · ${attrs}` : r.productName,
      onHand: r.onHand,
      reserved: r.reserved,
      available,
      onOrder: r.onOrder,
      soldPerDay: round(velocity, 2),
      daysOfCover: cover === null ? null : round(cover, 1),
      coverPct: isOut || cover === null ? (isOut ? 0 : 100) : Math.max(0, Math.min(100, round((cover / opts.thresholdDays) * 100, 0))),
      severity: !needsAttention ? "ok" : isOut ? "out" : cover !== null && cover < 3 ? "critical" : "low",
      suggestedQty: velocity > 0 ? Math.max(0, Math.ceil(velocity * opts.targetDays) - r.onHand - r.onOrder) : null,
    };
  });
}

/**
 * Which SKUs need attention: anything that cannot be sold right now, and anything selling fast enough
 * to run out within `thresholdDays`. Slow or dormant stock is not a warning. Most urgent first.
 */
export function stockWarnings(rows: readonly StockRow[], opts: WarningOptions): StockWarning[] {
  const out = stockLevels(rows, opts).filter((w) => w.severity !== "ok");
  const rank = (w: StockWarning) => (w.severity === "out" ? -1 : (w.daysOfCover ?? Infinity));
  return out.sort((a, b) => rank(a) - rank(b) || b.soldPerDay - a.soldPerDay || (a.sku < b.sku ? -1 : 1));
}

export type SegmentKey = "none" | "first" | "repeat" | "loyal";

export interface Segment {
  readonly key: SegmentKey;
  readonly label: string;
  readonly description: string;
  readonly count: number;
  readonly sharePct: number;
  readonly newThisWeek: number;
}

const SEGMENTS: ReadonlyArray<{ key: SegmentKey; label: string; description: string; of: (paid: number) => boolean }> = [
  { key: "none", label: "No purchase yet", description: "Signed up, nothing bought", of: (n) => n === 0 },
  { key: "first", label: "First purchase", description: "One paid order", of: (n) => n === 1 },
  { key: "repeat", label: "Repeat buyers", description: "2 to 3 paid orders", of: (n) => n >= 2 && n <= 3 },
  { key: "loyal", label: "Loyal", description: "4 or more paid orders", of: (n) => n >= 4 },
];

/** Which group a customer with this many paid orders belongs to. */
export const segmentOf = (paidOrders: number): SegmentKey => (SEGMENTS.find((s) => s.of(paidOrders)) as { key: SegmentKey }).key;

/** Groups customers by how many orders they have paid. Every customer lands in exactly one group. */
export function customerSegments(customers: readonly CustomerRow[], now: Date): Segment[] {
  const weekAgo = now.getTime() - 7 * DAY_MS;
  return SEGMENTS.map((s) => {
    const members = customers.filter((c) => s.of(c.paidOrders));
    const recent = members.filter((c) => (s.key === "none" ? c.joinedAt.getTime() : (c.lastPaidAt?.getTime() ?? 0)) >= weekAgo);
    return {
      key: s.key,
      label: s.label,
      description: s.description,
      count: members.length,
      sharePct: customers.length === 0 ? 0 : round((members.length / customers.length) * 100, 1),
      newThisWeek: recent.length,
    };
  });
}
