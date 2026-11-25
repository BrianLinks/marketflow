import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../app.js";
import { DAY_MS } from "../dates.js";
import { currentUser, parse } from "../http.js";
import { stockLevels } from "../metrics.js";
import { type Level, deriveNotifications } from "../notifications.js";
import { defaultSettings, settingsSchema } from "../pricing.js";
import { promotionViews } from "../promotion-views.js";

const staff = ["staff", "admin"] as const;
const BOOKS_CACHE_MS = 30_000; // reconciling reads every posting, so it is not repeated on every refresh
const KEY = /^[a-z]+:[A-Za-z0-9_.:-]{1,100}$/;
const dismissBody = z.strictObject({ keys: z.array(z.string().regex(KEY)).min(1).max(100) });

export function registerNotificationRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { analytics, ops, clock, notificationState, settings: store } = services;
  const currency = config.storeCurrency;
  let booksCache: { at: number; value: { balanced: boolean; problems: readonly string[] } } | undefined;

  function books() {
    const now = clock().getTime();
    if (!booksCache || now < booksCache.at || now - booksCache.at >= BOOKS_CACHE_MS) {
      const report = services.returns.reconcile(currency);
      booksCache = { at: now, value: { balanced: report.balanced, problems: report.problems } };
    }
    return booksCache.value;
  }

  /** Everything that needs attention right now, before anyone's dismissals are applied. */
  async function active() {
    const now = clock();
    const rows = await analytics.stockPosition(now, { from: new Date(now.getTime() - 14 * DAY_MS), to: new Date(now.getTime() + 1) });
    const stored = await store.get();
    const promotions = await promotionViews(services, currency, stored === undefined ? defaultSettings() : settingsSchema.parse(stored));
    return deriveNotifications({
      now,
      stock: stockLevels(rows, { lookbackDays: 14, thresholdDays: 14, targetDays: 30 }),
      unshipped: await analytics.unshippedOrders(currency),
      openPurchaseOrders: await ops.listPurchaseOrders(500, 0, "ordered"),
      promotions: promotions.map((p) => ({ id: p.id, name: p.name, status: p.status, endsAt: p.endsAt, maxUses: p.maxUses })),
      books: books(),
    });
  }

  // What needs attention, minus what this person has dismissed. A dismissal is forgotten once its problem is gone, so a
  // problem that comes back is announced again.
  app.get("/admin/notifications", { config: { access: staff } }, async (req) => {
    const user = currentUser(req);
    const all = await active();
    await notificationState.prune(user.id, new Set(all.map((n) => n.key)));
    const dismissed = await notificationState.dismissed(user.id);
    const items = all.filter((n) => !dismissed.has(n.key));
    const counts: Record<Level, number> = { critical: 0, warning: 0, info: 0 };
    for (const n of items) counts[n.level]++;
    return { items, dismissed: all.length - items.length, counts, generatedAt: clock().toISOString() };
  });

  // Only alerts that are active right now can be dismissed; anything else is ignored rather than stored.
  app.post("/admin/notifications/dismiss", { config: { access: staff, noAudit: "a person's own notification preferences" } }, async (req) => {
    const { keys } = parse(dismissBody, req.body);
    const live = new Set((await active()).map((n) => n.key));
    const accepted = [...new Set(keys)].filter((k) => live.has(k));
    await notificationState.dismiss(currentUser(req).id, accepted, clock());
    return { dismissed: accepted.length };
  });

  app.post("/admin/notifications/restore", { config: { access: staff, noAudit: "a person's own notification preferences" } }, async (req) => ({
    restored: await notificationState.restoreAll(currentUser(req).id),
  }));
}
