import { expect, test } from "@playwright/test";
import { ADMIN, apiFor, signIn, STAFF } from "./support";

test("a change an administrator makes in the browser appears in the activity log, with the old and new price", async ({ page, request }) => {
  const api = await apiFor(request, ADMIN);
  const product = (await api.get("/admin/products?limit=100")).products[2];
  const variant = product.variants[0];
  const to = variant.price.amount + 137;
  await signIn(page, ADMIN, "/#/products");
  await page.getByRole("button", { name: `Show versions of ${product.name}` }).click();
  await page.getByRole("button", { name: `Change price of ${variant.sku}` }).click();
  await page.getByRole("dialog").getByLabel("New price").fill((to / 100).toFixed(2));
  await page.getByRole("dialog").getByRole("button", { name: "Save price" }).click();
  await expect(page.getByText(new RegExp(`New price for ${variant.sku}`))).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: `Changed the price of ${variant.sku}` }).first();
  await expect(row).toContainText("Price changed");
  await expect(row).toContainText(ADMIN.email);
  await expect(row).toContainText("admin");
  await expect(row).toContainText(`from ${(variant.price.amount / 100).toFixed(2)} USD to ${(to / 100).toFixed(2)} USD`);
  await row.getByRole("button", { name: /^Show details/ }).click();
  const detail = page.getByRole("row").filter({ hasText: "effectiveFrom" });
  await expect(detail).toContainText(`from${variant.price.amount}`);
  await expect(detail).toContainText(`to${to}`);
});

test("a change staff make is recorded as theirs, and an administrator can find it by kind and by words", async ({ page, request }) => {
  const staffApi = await apiFor(request, STAFF);
  const stamp = `Dashboard-${Date.now()}`;
  const category = (await staffApi.post("/categories", { name: stamp })).body;
  expect(category.id).toBeTruthy();
  await signIn(page, ADMIN, "/#/activity");
  await page.getByLabel("Search activity").fill(stamp);
  const row = page.getByRole("row").filter({ hasText: `Created category ${stamp}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(STAFF.email);
  await expect(row).toContainText("staff");
  await page.getByLabel("Search activity").fill("");
  await page.getByRole("combobox", { name: "Kind of change" }).selectOption({ label: "Categories" });
  await expect(page.getByRole("row").filter({ hasText: `Created category ${stamp}` })).toHaveCount(1);
  await page.getByRole("combobox", { name: "Kind of change" }).selectOption({ label: "Orders" });
  await expect(page.getByRole("row").filter({ hasText: `Created category ${stamp}` })).toHaveCount(0);
});

test("shipping an order is recorded, and the entry links back to that order", async ({ page, request }) => {
  const staffApi = await apiFor(request, STAFF);
  const order = (await staffApi.get("/orders?state=paid&limit=1")).orders[0];
  await signIn(page, STAFF, `/#/orders/${order.id}`);
  await page.getByRole("dialog").getByRole("button", { name: "Mark as shipped" }).click();
  await expect(page.getByText("Marked as shipped")).toBeVisible();
  await page.keyboard.press("Escape"); // close the order, as a person would, before doing anything else
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Log out" }).click();
  await signIn(page, ADMIN, "/#/activity");
  const row = page.getByRole("row").filter({ hasText: `Shipped order ${order.id.slice(-8)}` });
  await expect(row).toContainText(STAFF.email);
  await row.getByRole("link", { name: "order" }).click();
  await expect(page.getByRole("dialog", { name: `Order ${order.id.slice(-8)}` })).toBeVisible();
});

test("staff cannot see the activity log: no link, a clear message, and the server refuses too", async ({ page, request }) => {
  await signIn(page, STAFF);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Activity" })).toHaveCount(0);
  await page.goto("/#/activity");
  await expect(page.getByText("Only administrators can view the activity log.")).toBeVisible();
  const token = (await (await request.post("/auth/login", { data: STAFF })).json()).token as string;
  expect((await request.get("/admin/audit", { headers: { authorization: `Bearer ${token}` } })).status()).toBe(403);
});

test("the log can be read but never written to or deleted, even by an administrator", async ({ request }) => {
  const token = (await (await request.post("/auth/login", { data: ADMIN })).json()).token as string;
  const headers = { authorization: `Bearer ${token}` };
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    expect((await request.fetch("/admin/audit", { method, headers, data: {} })).status(), method).toBe(404);
    expect((await request.fetch("/admin/audit/1", { method, headers, data: {} })).status(), method).toBe(404);
  }
});
