import { describe, expect, it } from "vitest";
import { changePrice, createCategory, createProduct, createVariant } from "@marketflow/catalog";
import { money } from "@marketflow/money";
import { addItem, createOrder } from "@marketflow/orders";
import { openDatabase, SqliteCatalogRepository, SqliteOrderRepository, SqliteUserRepository, StorageError } from "../src/index.js";
import { useTempDb } from "./helpers.js";

const at = new Date("2026-01-01T00:00:00Z");
const usd = (n: number) => money(n, "USD");

describe("users", () => {
  const user = (id: string, email: string) => ({ id, email, role: "customer" as const, passwordHash: "scrypt$x", createdAt: at });

  it("creates and finds users by email (any letter case) or id", async () => {
    const repo = new SqliteUserRepository(openDatabase());
    await repo.create(user("u1", "Ada@Example.com"));
    expect(await repo.findByEmail("ada@example.com")).toEqual(user("u1", "Ada@Example.com"));
    expect((await repo.findById("u1"))?.createdAt).toEqual(at);
    expect(await repo.findByEmail("nobody@example.com")).toBeUndefined();
    expect(await repo.findById("nope")).toBeUndefined();
  });

  it("refuses a second user with the same email, whatever the case", async () => {
    const repo = new SqliteUserRepository(openDatabase());
    await repo.create(user("u1", "ada@example.com"));
    await expect(repo.create(user("u2", "ADA@EXAMPLE.COM"))).rejects.toMatchObject({ code: "DUPLICATE" });
    await expect(repo.create(user("u2", "ada@example.com"))).rejects.toBeInstanceOf(StorageError);
  });

  it("changes a role, and the database rejects an invalid one", async () => {
    const db = openDatabase();
    const repo = new SqliteUserRepository(db);
    await repo.create(user("u1", "a@example.com"));
    await repo.setRole("u1", "staff");
    expect((await repo.findById("u1"))?.role).toBe("staff");
    expect(() => db.exec("UPDATE users SET role = 'superuser'")).toThrow();
  });
});

describe("catalog", () => {
  const tmp = useTempDb();
  async function seed(repo: SqliteCatalogRepository) {
    await repo.saveCategory(createCategory("c1", "Shirts"));
    await repo.saveProduct(createProduct("p1", "Tee", "c1"));
    const v = createVariant("TEE-1", "p1", usd(1000), at, { colour: "red" });
    await repo.saveVariant(v);
    return v;
  }

  it("round-trips categories, products and variants exactly", async () => {
    const repo = new SqliteCatalogRepository(openDatabase());
    const v = await seed(repo);
    expect(await repo.getCategory("c1")).toEqual({ id: "c1", name: "Shirts", parentId: null });
    expect(await repo.getProduct("p1")).toEqual({ id: "p1", name: "Tee", categoryId: "c1", active: true });
    expect(await repo.getVariant("TEE-1")).toEqual(v);
    expect((await repo.getVariant("TEE-1"))?.priceHistory[0]?.effectiveFrom).toBeInstanceOf(Date);
    expect(await repo.getVariant("NOPE-1")).toBeUndefined();
    expect(await repo.listCategories()).toHaveLength(1);
    expect(await repo.listVariants("p1")).toEqual([v]);
  });

  it("keeps the full price history when a price changes", async () => {
    const repo = new SqliteCatalogRepository(openDatabase());
    const v = await seed(repo);
    await repo.saveVariant(changePrice(v, usd(1500), new Date("2026-02-01T00:00:00Z")));
    expect((await repo.getVariant("TEE-1"))?.priceHistory.map((p) => p.price.amount)).toEqual([1000, 1500]);
  });

  it("will not store a product in a missing category or a variant for a missing product", async () => {
    const repo = new SqliteCatalogRepository(openDatabase());
    await expect(repo.saveProduct(createProduct("p9", "Orphan", "ghost"))).rejects.toThrow();
    await expect(repo.saveVariant(createVariant("ORPH-1", "ghost", usd(1), at))).rejects.toThrow();
  });

  it("lists products in creation order with paging", async () => {
    const repo = new SqliteCatalogRepository(openDatabase());
    await repo.saveCategory(createCategory("c1", "Cat"));
    for (const n of [1, 2, 3, 4]) await repo.saveProduct(createProduct(`p${n}`, `P${n}`, "c1"));
    expect((await repo.listProducts(2, 0)).map((p) => p.id)).toEqual(["p1", "p2"]);
    expect((await repo.listProducts(2, 2)).map((p) => p.id)).toEqual(["p3", "p4"]);
  });

  it("survives a restart", async () => {
    const file = tmp.path();
    const db = tmp.open(file);
    const v = await seed(new SqliteCatalogRepository(db));
    db.close();
    expect(await new SqliteCatalogRepository(tmp.open(file)).getVariant("TEE-1")).toEqual(v);
  });
});

describe("order listing", () => {
  const make = (id: string, customer: string | null) => addItem(createOrder(id, "USD", at, customer), "A", 1, usd(100));

  it("lists a customer's orders newest first, and nobody else's", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    for (const [id, c] of [["o1", "alice"], ["o2", "bob"], ["o3", "alice"], ["o4", null]] as const) await repo.save(make(id, c));
    expect((await repo.listByCustomer("alice", 10, 0)).map((o) => o.id)).toEqual(["o3", "o1"]);
    expect((await repo.listByCustomer("bob", 10, 0)).map((o) => o.id)).toEqual(["o2"]);
    expect(await repo.listByCustomer("carol", 10, 0)).toEqual([]);
  });

  it("pages, and lists everything for staff", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    for (const n of [1, 2, 3, 4, 5]) await repo.save(make(`o${n}`, "alice"));
    expect((await repo.listAll(2, 0)).map((o) => o.id)).toEqual(["o5", "o4"]);
    expect((await repo.listAll(2, 4)).map((o) => o.id)).toEqual(["o1"]);
    expect(await repo.listAll(100, 0)).toHaveLength(5);
  });

  it("remembers the owner across a round trip", async () => {
    const repo = new SqliteOrderRepository(openDatabase());
    await repo.save(make("o1", "alice"));
    expect((await repo.get("o1"))?.customerId).toBe("alice");
  });
});
