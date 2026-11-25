import { money } from "./http.js";
import type { PricingSettings } from "./pricing.js";
import type { Services } from "./services.js";

export type Promotion = PricingSettings["promotions"][number];
export type PromotionStatus = "live" | "paused" | "scheduled" | "ended" | "used_up";

/** Where a promotion stands right now: paused by hand, not started, over, out of uses, or live. */
export function statusOf(p: Promotion, liveUses: number, now: number): PromotionStatus {
  if (p.enabled === false) return "paused";
  if (p.startsAt && now < Date.parse(p.startsAt)) return "scheduled";
  if (p.endsAt && now >= Date.parse(p.endsAt)) return "ended";
  if (p.maxUses !== undefined && liveUses >= p.maxUses) return "used_up";
  return "live";
}

/** Every promotion with its status, live uses, and what it has earned and cost. */
export async function promotionViews(services: Services, currency: string, settings: PricingSettings) {
  const [claims, impact] = await Promise.all([services.analytics.promotionClaims(), services.analytics.promotionImpact(currency)]);
  const now = services.clock().getTime();
  return settings.promotions.map((p) => ({
    ...p,
    enabled: p.enabled !== false,
    status: statusOf(p, claims[p.id] ?? 0, now),
    liveUses: claims[p.id] ?? 0,
    orders: impact[p.id]?.orders ?? 0,
    discountGiven: money({ amount: impact[p.id]?.discount ?? 0, currency }),
  }));
}
