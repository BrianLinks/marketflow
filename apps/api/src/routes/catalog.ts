import { minor } from "../audit.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertAcyclic, changePrice, createCategory, createProduct, createVariant, priceAt, type Product } from "@marketflow/catalog";
import { money as makeMoney } from "@marketflow/money";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { money, parse } from "../http.js";

const idParam = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const skuParam = z.strictObject({ sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/) });
const page = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
const staff = ["staff", "admin"] as const;

const categoryBody = z.strictObject({ name: z.string().trim().min(1).max(100), parentId: z.string().max(64).optional() });
const productBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  categoryId: z.string().max(64),
  variants: z
    .array(
      z.strictObject({
        sku: z.string().regex(/^[A-Za-z0-9-]{2,32}$/),
        priceMinor: z.number().int().min(0).max(1_000_000_000),
        weightGrams: z.number().int().min(0).max(100_000_000).optional(),
        taxCategory: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
        attributes: z.record(z.string().max(50), z.string().max(100)).refine((r) => Object.keys(r).length <= 20, "at most 20 attributes").optional(),
      }),
    )
    .min(1)
    .max(100),
});
const priceBody = z.strictObject({ priceMinor: z.number().int().min(0).max(1_000_000_000), effectiveFrom: z.iso.datetime().optional() });
const activeBody = z.strictObject({ active: z.boolean() });

export function registerCatalogRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { catalog, clock } = services;

  async function present(p: Product) {
    const now = clock();
    const variants = await catalog.listVariants(p.id);
    return {
      id: p.id,
      name: p.name,
      categoryId: p.categoryId,
      active: p.active,
      variants: variants.map((v) => {
        const price = priceAt(v, now);
        return { sku: v.sku, attributes: v.attributes, weightGrams: v.weightGrams, taxCategory: v.taxCategory, price: price ? money(price) : null };
      }),
    };
  }

  app.get("/categories", { config: { access: "public" } }, async () => ({ categories: await catalog.listCategories() }));

  app.post("/categories", { config: { access: staff, audit: { action: "category.create", subjectType: "category", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Created category ${p.name}` } } }, async (req, reply) => {
    const body = parse(categoryBody, req.body);
    if (body.parentId && !(await catalog.getCategory(body.parentId))) throw new HttpError(404, "NOT_FOUND", "parent category not found");
    const category = createCategory(`cat_${crypto.randomUUID()}`, body.name, body.parentId ?? null);
    assertAcyclic(await catalog.listCategories(), category);
    await catalog.saveCategory(category);
    return reply.code(201).send(category);
  });

  // Customers only ever see active products.
  app.get("/products", { config: { access: "public" } }, async (req) => {
    const { limit, offset } = parse(page, req.query);
    const products = (await catalog.listProducts(limit, offset)).filter((p) => p.active);
    return { products: await Promise.all(products.map(present)), limit, offset };
  });

  // The same list, but including deactivated products, for the dashboard.
  app.get("/admin/products", { config: { access: staff } }, async (req) => {
    const { limit, offset } = parse(page, req.query);
    const products = await catalog.listProducts(limit, offset);
    return { products: await Promise.all(products.map(present)), limit, offset };
  });

  app.get("/products/:id", { config: { access: "public" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const product = await catalog.getProduct(id);
    if (!product?.active) throw new HttpError(404, "NOT_FOUND", "product not found");
    return present(product);
  });

  app.post("/products", { config: { access: staff, audit: { action: "product.create", subjectType: "product", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Added product ${p.name}`, details: (_r, p) => ({ skus: (p.variants ?? []).map((v: { sku: string }) => v.sku) }) } } }, async (req, reply) => {
    const body = parse(productBody, req.body);
    if (!(await catalog.getCategory(body.categoryId))) throw new HttpError(404, "NOT_FOUND", "category not found");
    const skus = body.variants.map((v) => v.sku);
    if (new Set(skus).size !== skus.length) throw new HttpError(409, "SKU_TAKEN", "a SKU appears twice in the request");
    for (const sku of skus) {
      if (await catalog.getVariant(sku)) throw new HttpError(409, "SKU_TAKEN", `SKU ${sku} already exists`);
    }
    // Everything is validated before the first write, so a bad request leaves nothing behind.
    const product = createProduct(`prod_${crypto.randomUUID()}`, body.name, body.categoryId);
    const now = clock();
    const variants = body.variants.map((v) =>
      createVariant(v.sku, product.id, makeMoney(v.priceMinor, config.storeCurrency), now, v.attributes ?? {}, {
        ...(v.weightGrams === undefined ? {} : { weightGrams: v.weightGrams }),
        ...(v.taxCategory === undefined ? {} : { taxCategory: v.taxCategory }),
      }),
    );
    await catalog.saveProduct(product);
    for (const v of variants) await catalog.saveVariant(v);
    return reply.code(201).send(await present(product));
  });

  app.patch("/products/:id", { config: { access: staff, audit: { action: "product.update", subjectType: "product", subjectId: (_r, p) => p.id, summary: (_r, p) => `${p.active ? "Showed" : "Hid"} product ${p.name}`, details: (_r, p) => ({ active: p.active }) } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { active } = parse(activeBody, req.body);
    const product = await catalog.getProduct(id);
    if (!product) throw new HttpError(404, "NOT_FOUND", "product not found");
    const updated = { ...product, active };
    await catalog.saveProduct(updated);
    return present(updated);
  });

  app.patch("/variants/:sku/price", { config: { access: staff, audit: { action: "price.change", subjectType: "variant", subjectId: (_r, p) => p.sku, summary: (_r, p) => `Changed the price of ${p.sku}` } } }, async (req) => {
    const { sku } = parse(skuParam, req.params);
    const body = parse(priceBody, req.body);
    const variant = await catalog.getVariant(sku);
    if (!variant) throw new HttpError(404, "NOT_FOUND", "SKU not found");
    const at = body.effectiveFrom ? new Date(body.effectiveFrom) : clock();
    const before = priceAt(variant, clock());
    req.audit.summary = `Changed the price of ${sku} from ${before ? minor(before.amount, before.currency) : "no price"} to ${minor(body.priceMinor, config.storeCurrency)}`;
    req.audit.details = { sku, from: before ? before.amount : null, to: body.priceMinor, currency: config.storeCurrency, effectiveFrom: at.toISOString() };
    const updated = changePrice(variant, makeMoney(body.priceMinor, config.storeCurrency), at);
    await catalog.saveVariant(updated);
    const now = priceAt(updated, clock());
    return { sku, currentPrice: now ? money(now) : null, priceHistory: updated.priceHistory.map((p) => ({ effectiveFrom: p.effectiveFrom.toISOString(), price: money(p.price) })) };
  });
}
