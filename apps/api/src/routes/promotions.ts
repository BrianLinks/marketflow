import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { KeyedMutex } from "@marketflow/concurrency";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { idempotencyKey, money, parse } from "../http.js";
import { buildPricing, defaultSettings, type PricingSettings, promotionInput, settingsSchema } from "../pricing.js";

type Promotion = PricingSettings["promotions"][number];
export type PromotionStatus = "live" | "paused" | "scheduled" | "ended" | "used_up";

const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

/** Same content, whatever order the keys arrived in. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function registerPromotionRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { analytics, settings: store, clock } = services;
  const currency = config.storeCurrency;
  const lock = new KeyedMutex();

  /**
   * Reads the saved settings, applies one change, checks the result with the pricing engine's own rules, and saves it.
   * Changes run one at a time, so two admins editing at once cannot overwrite each other.
   */
  function change<T>(fn: (s: PricingSettings) => { next: PricingSettings; out: T }): Promise<T> {
    return lock.run("pricing-settings", async () => {
      const stored = await store.get();
      const current = stored === undefined ? defaultSettings() : settingsSchema.parse(stored);
      const { next, out } = fn(current);
      if (next !== current) {
        buildPricing(next, currency); // throws a 400 if the engine would refuse it (duplicate code, bad dates, ...)
        await store.save(next, clock());
      }
      return out;
    });
  }

  const statusOf = (p: Promotion, liveUses: number, now: number): PromotionStatus => {
    if (p.enabled === false) return "paused";
    if (p.startsAt && now < Date.parse(p.startsAt)) return "scheduled";
    if (p.endsAt && now >= Date.parse(p.endsAt)) return "ended";
    if (p.maxUses !== undefined && liveUses >= p.maxUses) return "used_up";
    return "live";
  };

  async function views(settings: PricingSettings) {
    const [claims, impact] = await Promise.all([analytics.promotionClaims(), analytics.promotionImpact(currency)]);
    const now = clock().getTime();
    return settings.promotions.map((p) => ({
      ...p,
      enabled: p.enabled !== false,
      status: statusOf(p, claims[p.id] ?? 0, now),
      liveUses: claims[p.id] ?? 0,
      orders: impact[p.id]?.orders ?? 0,
      discountGiven: money({ amount: impact[p.id]?.discount ?? 0, currency }),
    }));
  }
  const load = async (): Promise<PricingSettings> => {
    const stored = await store.get();
    return stored === undefined ? defaultSettings() : settingsSchema.parse(stored);
  };
  const viewOf = async (id: string) => {
    const v = (await views(await load())).find((p) => p.id === id);
    if (!v) throw new HttpError(404, "NOT_FOUND", "promotion not found");
    return v;
  };

  app.get("/admin/promotions", { config: { access: ["staff", "admin"] } }, async () => ({ promotions: await views(await load()), now: clock().toISOString() }));

  // Creating is safe to repeat: the same Idempotency-Key and content returns the promotion that already exists.
  app.post("/admin/promotions", { config: { access: ["admin"] } }, async (req, reply) => {
    const key = idempotencyKey(req);
    const body = parse(promotionInput, req.body);
    const id = `promo_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    const created = await change((s) => {
      const existing = s.promotions.find((p) => p.id === id);
      if (existing) {
        const { id: _id, ...rest } = existing;
        if (stable(rest) !== stable(body)) throw new HttpError(409, "IDEMPOTENCY_CONFLICT", "that key was used for a different promotion");
        return { next: s, out: false };
      }
      return { next: { ...s, promotions: [...s.promotions, { id, ...body }] }, out: true };
    });
    return reply.code(created ? 201 : 200).send(await viewOf(id));
  });

  // Replaces everything except the id.
  app.put("/admin/promotions/:id", { config: { access: ["admin"] } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(promotionInput, req.body);
    await change((s) => {
      if (!s.promotions.some((p) => p.id === id)) throw new HttpError(404, "NOT_FOUND", "promotion not found");
      return { next: { ...s, promotions: s.promotions.map((p) => (p.id === id ? { id, ...body } : p)) }, out: null };
    });
    return viewOf(id);
  });

  for (const [action, enabled] of [["pause", false], ["resume", true]] as const) {
    app.post(`/admin/promotions/:id/${action}`, { config: { access: ["admin"] } }, async (req) => {
      const { id } = parse(idParam, req.params);
      await change((s) => {
        const found = s.promotions.find((p) => p.id === id);
        if (!found) throw new HttpError(404, "NOT_FOUND", "promotion not found");
        if ((found.enabled !== false) === enabled) return { next: s, out: null }; // already in that state
        return { next: { ...s, promotions: s.promotions.map((p) => (p.id === id ? { ...p, enabled } : p)) }, out: null };
      });
      return viewOf(id);
    });
  }

  // A promotion that was ever used stays on file, because orders and the books refer to it. Pause it instead.
  app.delete("/admin/promotions/:id", { config: { access: ["admin"] } }, async (req) => {
    const { id } = parse(idParam, req.params);
    return lock.run("pricing-settings", async () => {
      const s = await load();
      if (!s.promotions.some((p) => p.id === id)) throw new HttpError(404, "NOT_FOUND", "promotion not found");
      const [claims, impact] = await Promise.all([analytics.promotionClaims(), analytics.promotionImpact(currency)]);
      if ((claims[id] ?? 0) > 0 || (impact[id]?.orders ?? 0) > 0) {
        throw new HttpError(409, "PROMOTION_IN_USE", "this promotion has been used by orders; pause it instead of deleting it");
      }
      await store.save({ ...s, promotions: s.promotions.filter((p) => p.id !== id) }, clock());
      return { deleted: true, id };
    });
  });
}
