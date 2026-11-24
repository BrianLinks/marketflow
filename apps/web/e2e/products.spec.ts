import { expect, test } from "@playwright/test";
import { apiFor, signIn, STAFF } from "./support";

test("creating a product with a new category arrives exactly as typed", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  await signIn(page, STAFF, "/#/products/new");
  const dialog = page.getByRole("dialog", { name: "New product" });
  await dialog.getByLabel("Name", { exact: true }).fill("Browser Lamp");
  await dialog.getByRole("combobox", { name: /^Category/ }).selectOption({ label: "+ New category…" });
  await dialog.getByLabel("New category name").fill("Lighting");
  await dialog.getByLabel("SKU 1").fill("lamp-browser");
  await dialog.getByLabel("Price 1").fill("24.50");
  await dialog.getByLabel("Weight 1").fill("800");
  await dialog.getByLabel("Tax category 1").fill("reduced");
  await dialog.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByText("Added Browser Lamp")).toBeVisible();
  const made = (await api.get("/admin/products?limit=100")).products.find((p: any) => p.name === "Browser Lamp");
  expect(made.variants).toEqual([{ sku: "LAMP-BROWSER", attributes: {}, weightGrams: 800, taxCategory: "reduced", price: { amount: 2450, currency: "USD" } }]);
  await expect(page).toHaveURL(/#\/products$/);
  await expect(page.getByRole("row").filter({ hasText: "Browser Lamp" })).toBeVisible();
});

test("a price change is validated as you type, and takes effect on the server", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const product = (await api.get("/admin/products?limit=100")).products[0];
  const sku = product.variants[0].sku;
  await signIn(page, STAFF, "/#/products");
  await page.getByRole("button", { name: `Show versions of ${product.name}` }).click();
  await page.getByRole("button", { name: `Change price of ${sku}` }).click();
  const dialog = page.getByRole("dialog", { name: `Change price of ${sku}` });
  for (const bad of ["12.345", "abc", "", "-1", "1,000"]) {
    await dialog.getByLabel("New price").fill(bad);
    await expect(dialog.getByRole("button", { name: "Save price" }), bad).toBeDisabled();
  }
  await dialog.getByLabel("New price").fill("19.99");
  await dialog.getByRole("button", { name: "Save price" }).click();
  await expect(page.getByText(new RegExp(`New price for ${sku}: \\$19\\.99`))).toBeVisible();
  const updated = (await api.get("/admin/products?limit=100")).products.find((p: any) => p.id === product.id).variants.find((v: any) => v.sku === sku);
  expect(updated.price.amount).toBe(1999);
});

test("hiding a product removes it from the public shop, and showing it brings it back", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const product = (await api.get("/admin/products?limit=100")).products[1];
  const publicIds = async () => ((await (await request.get("/products?limit=100")).json()).products as any[]).map((p) => p.id);
  await signIn(page, STAFF, "/#/products");
  await page.getByRole("button", { name: `Hide ${product.name}` }).click();
  await expect(page.getByText(`${product.name} is now hidden from customers`)).toBeVisible();
  expect(await publicIds()).not.toContain(product.id);
  await page.getByRole("button", { name: `Show ${product.name}` }).click();
  await expect(page.getByText(`${product.name} is now on sale`)).toBeVisible();
  expect(await publicIds()).toContain(product.id);
});
