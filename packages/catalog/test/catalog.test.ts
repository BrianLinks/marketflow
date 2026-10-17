import { describe, expect, it } from "vitest";
import { money } from "@marketflow/money";
import {
  assertAcyclic, CatalogError, changePrice, createCategory, createProduct, createVariant, priceAt,
} from "../src/index.js";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const usd = (n: number) => money(n, "USD");

describe("categories", () => {
  it("rejects blank names and self-parenting", () => {
    expect(() => createCategory("a", "  ")).toThrow(CatalogError);
    expect(() => createCategory("a", "A", "a")).toThrow(CatalogError);
  });
  it("detects cycles", () => {
    const a = createCategory("a", "A", "b");
    const b = createCategory("b", "B", "a");
    expect(() => assertAcyclic([a], b)).toThrow(/cycle/);
  });
  it("accepts a valid tree", () => {
    const root = createCategory("root", "Root");
    const child = createCategory("child", "Child", "root");
    expect(() => assertAcyclic([root], child)).not.toThrow();
  });
});

describe("products and variants", () => {
  it("trims product names and requires one", () => {
    expect(createProduct("p1", " Shirt ", "c1").name).toBe("Shirt");
    expect(() => createProduct("p1", "", "c1")).toThrow(CatalogError);
  });
  it("validates SKU format and price", () => {
    expect(() => createVariant("bad sku", "p1", usd(100), d("2026-01-01"))).toThrow(/SKU/);
    expect(() => createVariant("SKU-1", "p1", usd(-1), d("2026-01-01"))).toThrow(/negative/);
  });
});

describe("price history", () => {
  const v0 = createVariant("SHIRT-M", "p1", usd(2000), d("2026-01-01"));
  const v1 = changePrice(v0, usd(2500), d("2026-06-01"));

  it("resolves the price in force at a date", () => {
    expect(priceAt(v1, d("2025-12-31"))).toBeUndefined();
    expect(priceAt(v1, d("2026-03-01"))?.amount).toBe(2000);
    expect(priceAt(v1, d("2026-06-01"))?.amount).toBe(2500);
  });
  it("is append-only and does not mutate the original", () => {
    expect(v0.priceHistory).toHaveLength(1);
    expect(v1.priceHistory).toHaveLength(2);
  });
  it("rejects out-of-order dates and currency changes", () => {
    expect(() => changePrice(v1, usd(1), d("2026-05-01"))).toThrow(/after/);
    expect(() => changePrice(v1, money(1, "KES"), d("2026-07-01"))).toThrow(/currency/);
  });
});
