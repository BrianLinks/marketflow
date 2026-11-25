import type { FastifyInstance } from "fastify";
import type { Ctx } from "../app.js";
import { buildPricing, defaultSettings, loadPricing, settingsSchema } from "../pricing.js";
import { parse } from "../http.js";

export function registerPricingRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  // Customers need to know what delivery options exist before they check out.
  app.get("/shipping-methods", { config: { access: "public" } }, async () => {
    const { settings } = await loadPricing(services, config.storeCurrency);
    return { shippingMethods: settings.shippingMethods.map((m) => ({ id: m.id, name: m.name, regions: m.regions })) };
  });

  app.get("/admin/pricing", { config: { access: ["staff", "admin"] } }, async () => (await loadPricing(services, config.storeCurrency)).settings);

  // The whole document is validated (shape first, then the pricing engine's own rules) before anything is saved.
  app.put("/admin/pricing", { config: { access: ["admin"], audit: { action: "pricing.update", subjectType: "pricing", subjectId: () => "settings", summary: () => "Updated the pricing rules", details: (_r, p) => ({ promotions: (p.promotions ?? []).length, taxRules: (p.taxRules ?? []).length, shippingMethods: (p.shippingMethods ?? []).length }) } } }, async (req) => {
    const settings = parse(settingsSchema, req.body);
    buildPricing(settings, config.storeCurrency);
    await services.settings.save(settings, services.clock());
    return settings;
  });

  app.get("/admin/pricing/defaults", { config: { access: ["staff", "admin"] } }, async () => defaultSettings());
}
