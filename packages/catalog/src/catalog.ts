import { type Money, money } from "@marketflow/money";

export class CatalogError extends Error {}

export interface Category {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly categoryId: string;
  readonly active: boolean;
}

/** One price effective from a point in time. History is append-only. */
export interface PricePoint {
  readonly effectiveFrom: Date;
  readonly price: Money;
}

export interface Variant {
  readonly sku: string;
  readonly productId: string;
  readonly attributes: Readonly<Record<string, string>>;
  /** Shipping weight of one unit. */
  readonly weightGrams: number;
  /** Which tax rules apply, e.g. "standard", "reduced" or "exempt". */
  readonly taxCategory: string;
  readonly priceHistory: readonly PricePoint[];
}

const SKU = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
const TAX_CATEGORY = /^[a-z][a-z0-9_-]{0,31}$/;

export function createCategory(id: string, name: string, parentId: string | null = null): Category {
  if (!name.trim()) throw new CatalogError("category name is required");
  if (parentId === id) throw new CatalogError("category cannot be its own parent");
  return { id, name: name.trim(), parentId };
}

/** Walks parent links; throws if adding `candidate` would create a cycle. */
export function assertAcyclic(categories: readonly Category[], candidate: Category): void {
  const byId = new Map(categories.map((c) => [c.id, c]));
  byId.set(candidate.id, candidate);
  const seen = new Set<string>();
  for (let cur: Category | undefined = candidate; cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    if (seen.has(cur.id)) throw new CatalogError(`category cycle through ${cur.id}`);
    seen.add(cur.id);
  }
}

export function createProduct(id: string, name: string, categoryId: string): Product {
  if (!name.trim()) throw new CatalogError("product name is required");
  return { id, name: name.trim(), categoryId, active: true };
}

export function createVariant(
  sku: string,
  productId: string,
  initialPrice: Money,
  effectiveFrom: Date,
  attributes: Record<string, string> = {},
  options: { weightGrams?: number; taxCategory?: string } = {},
): Variant {
  if (!SKU.test(sku)) throw new CatalogError(`invalid SKU: ${sku}`);
  if (initialPrice.amount < 0) throw new CatalogError("price cannot be negative");
  const weightGrams = options.weightGrams ?? 0;
  const taxCategory = options.taxCategory ?? "standard";
  if (!Number.isSafeInteger(weightGrams) || weightGrams < 0) throw new CatalogError("weight must be a non-negative integer of grams");
  if (!TAX_CATEGORY.test(taxCategory)) throw new CatalogError(`invalid tax category: ${taxCategory}`);
  return { sku, productId, attributes: { ...attributes }, weightGrams, taxCategory, priceHistory: [{ effectiveFrom, price: initialPrice }] };
}

/** Returns a new variant with an additional price point; effective dates must increase. */
export function changePrice(variant: Variant, price: Money, effectiveFrom: Date): Variant {
  const last = variant.priceHistory[variant.priceHistory.length - 1];
  if (!last) throw new CatalogError("variant has no price history");
  if (price.currency !== last.price.currency) throw new CatalogError("currency cannot change");
  if (price.amount < 0) throw new CatalogError("price cannot be negative");
  if (effectiveFrom.getTime() <= last.effectiveFrom.getTime()) {
    throw new CatalogError("new price must take effect after the previous one");
  }
  return { ...variant, priceHistory: [...variant.priceHistory, { effectiveFrom, price }] };
}

/** The price in force at `at`, or undefined before the first price point. */
export function priceAt(variant: Variant, at: Date): Money | undefined {
  let found: Money | undefined;
  for (const point of variant.priceHistory) {
    if (point.effectiveFrom.getTime() <= at.getTime()) found = point.price;
  }
  return found;
}

export const zero = (currency: string): Money => money(0, currency);
