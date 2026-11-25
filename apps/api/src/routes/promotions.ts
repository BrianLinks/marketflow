import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { KeyedMutex } from "@marketflow/concurrency";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { idempotencyKey, parse } from "../http.js";
import { buildPricing, defaultSettings, type PricingSettings, promotionInput, settingsSchema } from "../pricing.js";
import { promotionViews } from "../promotion-views.js";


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

  const views = (settings: PricingSettings) => promotionViews(services, currency, settings);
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
  app.post("/admin/promotions", { config: { access: ["admin"], audit: { action: "promotion.create", subjectType: "promotion", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Created promotion ${p.name}`, details: (_r, p) => ({ code: p.code ?? null }) } } }, async (req, reply) => {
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
  app.put("/admin/promotions/:id", { config: { access: ["admin"], audit: { action: "promotion.update", subjectType: "promotion", subjectId: (_r, p) => p.id, summary: (_r, p) => `Edited promotion ${p.name}` } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(promotionInput, req.body);
    await change((s) => {
      const prev = s.promotions.find((p) => p.id === id);
      if (!prev) throw new HttpError(404, "NOT_FOUND", "promotion not found");
      // Say which fields actually changed; saving the same terms again records nothing.
      // An edit that does not mention whether the promotion is on keeps it as it was: fixing a typo in a paused promotion
      // must not put it live.
      const merged = { ...body, ...(body.enabled === undefined && prev.enabled !== undefined ? { enabled: prev.enabled } : {}) };
      const { id: _id, ...before } = prev;
      const changed = [...new Set([...Object.keys(before), ...Object.keys(merged)])].filter((k) => stable((before as Record<string, unknown>)[k]) !== stable((merged as Record<string, unknown>)[k])).sort();
      req.audit.details = { changed };
      if (changed.length === 0) req.audit.skip = true;
      else req.audit.summary = `Edited promotion ${body.name} (${changed.join(", ")})`;
      return { next: { ...s, promotions: s.promotions.map((p) => (p.id === id ? { id, ...merged } : p)) }, out: null };
    });
    return viewOf(id);
  });

  for (const [action, enabled] of [["pause", false], ["resume", true]] as const) {
    app.post(`/admin/promotions/:id/${action}`, { config: { access: ["admin"], audit: { action: `promotion.${action}`, subjectType: "promotion", subjectId: (_r, p) => p.id, summary: (_r, p) => `${enabled ? "Resumed" : "Paused"} promotion ${p.name}` } } }, async (req) => {
      const { id } = parse(idParam, req.params);
      await change((s) => {
        const found = s.promotions.find((p) => p.id === id);
        if (!found) throw new HttpError(404, "NOT_FOUND", "promotion not found");
        if ((found.enabled !== false) === enabled) {
          req.audit.skip = true; // nothing changed, so nothing to record
          return { next: s, out: null }; // already in that state
        }
        return { next: { ...s, promotions: s.promotions.map((p) => (p.id === id ? { ...p, enabled } : p)) }, out: null };
      });
      return viewOf(id);
    });
  }

  // A promotion that was ever used stays on file, because orders and the books refer to it. Pause it instead.
  app.delete("/admin/promotions/:id", { config: { access: ["admin"], audit: { action: "promotion.delete", subjectType: "promotion", subjectId: (_r, p) => p.id, summary: (_r, p) => `Deleted promotion ${p.id}` } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    return lock.run("pricing-settings", async () => {
      const s = await load();
      if (!s.promotions.some((p) => p.id === id)) throw new HttpError(404, "NOT_FOUND", "promotion not found");
      const [claims, impact] = await Promise.all([analytics.promotionClaims(), analytics.promotionImpact(currency)]);
      if ((claims[id] ?? 0) > 0 || (impact[id]?.orders ?? 0) > 0) {
        throw new HttpError(409, "PROMOTION_IN_USE", "this promotion has been used by orders; pause it instead of deleting it");
      }
      const gone = s.promotions.find((p) => p.id === id);
      req.audit.summary = `Deleted promotion ${gone?.name ?? id}`;
      req.audit.details = { name: gone?.name ?? null, code: gone?.code ?? null };
      await store.save({ ...s, promotions: s.promotions.filter((p) => p.id !== id) }, clock());
      return { deleted: true, id };
    });
  });
}
