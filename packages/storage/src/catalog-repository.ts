import type { DatabaseSync } from "node:sqlite";
import type { Category, Product, Variant } from "@marketflow/catalog";
import { money } from "@marketflow/money";

interface RawVariant extends Omit<Variant, "priceHistory" | "weightGrams" | "taxCategory"> {
  weightGrams?: number;
  taxCategory?: string;
  priceHistory: Array<{ effectiveFrom: string; price: { amount: number; currency: string } }>;
}

const reviveVariant = (body: string): Variant => {
  const raw = JSON.parse(body) as RawVariant;
  return {
    ...raw,
    weightGrams: raw.weightGrams ?? 0,
    taxCategory: raw.taxCategory ?? "standard",
    priceHistory: raw.priceHistory.map((p) => ({
      effectiveFrom: new Date(p.effectiveFrom),
      price: money(p.price.amount, p.price.currency),
    })),
  };
};

type Body = { body: string };
const parse = <T>(row: unknown): T | undefined => (row ? (JSON.parse((row as Body).body) as T) : undefined);

/** Categories, products and variants. Foreign keys make orphans impossible. */
export class SqliteCatalogRepository {
  private readonly stmts;

  constructor(db: DatabaseSync) {
    this.stmts = {
      putCategory: db.prepare("INSERT INTO categories (id, body) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body"),
      getCategory: db.prepare("SELECT body FROM categories WHERE id = ?"),
      allCategories: db.prepare("SELECT body FROM categories ORDER BY rowid"),
      putProduct: db.prepare("INSERT INTO products (id, category_id, body) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET category_id = excluded.category_id, body = excluded.body"),
      getProduct: db.prepare("SELECT body FROM products WHERE id = ?"),
      pageProducts: db.prepare("SELECT body FROM products ORDER BY rowid LIMIT ? OFFSET ?"),
      putVariant: db.prepare("INSERT INTO variants (sku, product_id, body) VALUES (?, ?, ?) ON CONFLICT (sku) DO UPDATE SET body = excluded.body"),
      getVariant: db.prepare("SELECT body FROM variants WHERE sku = ?"),
      variantsOf: db.prepare("SELECT body FROM variants WHERE product_id = ? ORDER BY rowid"),
    };
  }

  async saveCategory(c: Category): Promise<void> {
    this.stmts.putCategory.run(c.id, JSON.stringify(c));
  }
  async getCategory(id: string): Promise<Category | undefined> {
    return parse<Category>(this.stmts.getCategory.get(id));
  }
  async listCategories(): Promise<Category[]> {
    return this.stmts.allCategories.all().map((r) => parse<Category>(r) as Category);
  }

  async saveProduct(p: Product): Promise<void> {
    this.stmts.putProduct.run(p.id, p.categoryId, JSON.stringify(p));
  }
  async getProduct(id: string): Promise<Product | undefined> {
    return parse<Product>(this.stmts.getProduct.get(id));
  }
  async listProducts(limit: number, offset: number): Promise<Product[]> {
    return this.stmts.pageProducts.all(limit, offset).map((r) => parse<Product>(r) as Product);
  }

  async saveVariant(v: Variant): Promise<void> {
    this.stmts.putVariant.run(v.sku, v.productId, JSON.stringify(v));
  }
  async getVariant(sku: string): Promise<Variant | undefined> {
    const row = this.stmts.getVariant.get(sku);
    return row ? reviveVariant((row as Body).body) : undefined;
  }
  async listVariants(productId: string): Promise<Variant[]> {
    return this.stmts.variantsOf.all(productId).map((r) => reviveVariant((r as Body).body));
  }
}
