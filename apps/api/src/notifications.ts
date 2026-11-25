import type { StockWarning } from "./metrics.js";
import type { PromotionStatus } from "./promotion-views.js";

export type Level = "critical" | "warning" | "info";
export type NotificationType = "stock" | "shipping" | "purchasing" | "promotion" | "books";

export interface Notification {
  /** Stable for as long as the situation is the same, and different when it changes, so a dismissal only lasts as long as the problem looks the same. */
  readonly key: string;
  readonly type: NotificationType;
  readonly level: Level;
  readonly title: string;
  readonly detail: string;
  readonly href: string;
}

export interface NotificationInput {
  readonly now: Date;
  readonly stock: readonly StockWarning[];
  /** Paid orders that have not been shipped. */
  readonly unshipped: ReadonlyArray<{ id: string; paidAt: Date }>;
  /** Purchase orders that are still on their way. */
  readonly openPurchaseOrders: ReadonlyArray<{ id: string; sku: string; createdAt: Date }>;
  readonly promotions: ReadonlyArray<{ id: string; name: string; status: PromotionStatus; endsAt?: string | undefined; maxUses?: number | undefined }>;
  readonly books: { readonly balanced: boolean; readonly problems: readonly string[] };
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** A paid order should ship within a day; after three it is urgent. */
export const SHIP_AFTER = DAY;
export const SHIP_URGENT_AFTER = 3 * DAY;
/** Stock on order for more than two weeks is late. */
export const PURCHASE_LATE_AFTER = 14 * DAY;
/** A promotion is flagged when it ends within three days. */
export const PROMOTION_ENDING_WITHIN = 3 * DAY;

const RANK: Record<Level, number> = { critical: 0, warning: 1, info: 2 };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "5 hours", "3 days": the largest whole unit. */
export function age(ms: number): string {
  if (ms >= DAY) return plural(Math.floor(ms / DAY), "day", "days");
  if (ms >= HOUR) return plural(Math.floor(ms / HOUR), "hour", "hours");
  return plural(Math.max(0, Math.floor(ms / 60_000)), "minute", "minutes");
}

/**
 * Everything that needs a person's attention right now, worked out from the shop's live state. Most urgent first;
 * within a level, in a steady order, so the list does not shuffle between refreshes.
 */
export function deriveNotifications(input: NotificationInput): Notification[] {
  const out: Notification[] = [];
  const now = input.now.getTime();

  for (const w of input.stock) {
    if (w.severity === "out") {
      out.push({
        key: `stock:${w.sku}:out`, type: "stock", level: "critical", href: "#/inventory",
        title: `${w.label} is out of stock`,
        detail: `${w.soldPerDay > 0 ? `Selling ${w.soldPerDay} a day. ` : ""}${w.onOrder > 0 ? `${w.onOrder} on order.` : "Nothing on order."}`,
      });
    } else if (w.severity === "critical") {
      out.push({
        key: `stock:${w.sku}:critical`, type: "stock", level: "warning", href: "#/inventory",
        title: `${w.label} will run out in ${w.daysOfCover} days`,
        detail: `${w.available} left, selling ${w.soldPerDay} a day. ${w.onOrder > 0 ? `${w.onOrder} on order.` : "Nothing on order."}`,
      });
    }
  }

  const waiting = input.unshipped.filter((o) => now - o.paidAt.getTime() >= SHIP_AFTER).sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || (a.id < b.id ? -1 : 1));
  const oldest = waiting[0];
  if (oldest) {
    const waited = now - oldest.paidAt.getTime();
    out.push({
      key: `shipping:${oldest.id}`, type: "shipping", level: waited >= SHIP_URGENT_AFTER ? "critical" : "warning", href: `#/orders/${oldest.id}`,
      title: `${plural(waiting.length, "paid order", "paid orders")} waiting to ship`,
      detail: `The oldest was paid ${age(waited)} ago.`,
    });
  }

  const late = input.openPurchaseOrders.filter((p) => now - p.createdAt.getTime() >= PURCHASE_LATE_AFTER).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const lateFirst = late[0];
  if (lateFirst) {
    out.push({
      key: `purchasing:${lateFirst.id}`, type: "purchasing", level: "warning", href: "#/inventory",
      title: `${plural(late.length, "purchase order", "purchase orders")} overdue`,
      detail: `The oldest, ${lateFirst.sku}, was placed ${age(now - lateFirst.createdAt.getTime())} ago.`,
    });
  }

  for (const p of input.promotions) {
    if (p.status === "used_up") {
      out.push({ key: `promotion:${p.id}:used_up`, type: "promotion", level: "warning", href: "#/promotions", title: `${p.name} has been used up`, detail: p.maxUses === undefined ? "Every use is taken." : `All ${p.maxUses} uses are taken.` });
    } else if (p.status === "live" && p.endsAt) {
      const left = Date.parse(p.endsAt) - now;
      if (left > 0 && left <= PROMOTION_ENDING_WITHIN) {
        out.push({ key: `promotion:${p.id}:ending`, type: "promotion", level: "info", href: "#/promotions", title: `${p.name} ends soon`, detail: `It ends in ${age(left)}.` });
      }
    }
  }

  if (!input.books.balanced) {
    out.push({
      key: "books:unbalanced", type: "books", level: "critical", href: "#/",
      title: "The books do not balance",
      detail: (input.books.problems[0] ?? "The accounts and the payment records disagree.").slice(0, 200),
    });
  }

  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
