import { expect, test } from "@playwright/test";
import { apiFor, signIn, STAFF } from "./support";

test("restocking from a warning creates exactly one purchase order, even on a double click", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const warn = (await api.get("/admin/analytics/inventory-warnings?limit=3")).items[0];
  expect(warn, "the seeded shop has something running low").toBeDefined();
  const before = (await api.get("/admin/purchase-orders?status=ordered")).purchaseOrders.length;
  await signIn(page);
  await page.getByRole("button", { name: `Restock Now: ${warn.label}` }).click();
  const dialog = page.getByRole("dialog", { name: `Restock ${warn.label}` });
  const expected = warn.suggestedQty > 0 ? warn.suggestedQty : 10;
  await expect(dialog.getByLabel("Quantity to order")).toHaveValue(String(expected));
  await dialog.getByRole("button", { name: "Create purchase order" }).dblclick();
  await expect(page.getByText(new RegExp(`^Ordered ${expected} × `))).toBeVisible();
  await expect(dialog).toBeHidden();
  const after = (await api.get("/admin/purchase-orders?status=ordered")).purchaseOrders;
  expect(after).toHaveLength(before + 1);
  expect(after[0]).toMatchObject({ sku: warn.sku, qty: expected });
  await expect(page.getByRole("region", { name: "Inventory Warnings" })).toContainText(`${warn.onOrder + expected} on order`);
});

test("the restock form will not accept a quantity that makes no sense", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const warn = (await api.get("/admin/analytics/inventory-warnings?limit=1")).items[0];
  await signIn(page);
  await page.getByRole("button", { name: `Restock Now: ${warn.label}` }).click();
  const dialog = page.getByRole("dialog");
  for (const bad of ["0", "-3", "1.5", "", "2000000"]) {
    await dialog.getByLabel("Quantity to order").fill(bad);
    await expect(dialog.getByRole("button", { name: "Create purchase order" }), `quantity ${JSON.stringify(bad)}`).toBeDisabled();
  }
  await dialog.getByLabel("Quantity to order").fill("5");
  await expect(dialog.getByRole("button", { name: "Create purchase order" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("contacting the supplier saves a draft that the Inventory page can show", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const warn = (await api.get("/admin/analytics/inventory-warnings?limit=1")).items[0];
  await signIn(page);
  await page.getByRole("button", { name: `Contact supplier about ${warn.label}` }).click();
  await expect(page.getByText(/saved to the outbox/)).toBeVisible();
  const [message] = (await api.get("/admin/outbox")).messages;
  expect(message.body).toContain(warn.sku);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Inventory" }).click();
  const outbox = page.getByRole("region", { name: "Supplier outbox" });
  await outbox.getByText(message.subject).click();
  await expect(outbox.getByText(new RegExp(`Stock on hand: ${warn.onHand}`))).toBeVisible();
});

test("marking a purchase order received adds exactly that stock", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const po = (await api.get("/admin/purchase-orders?status=ordered")).purchaseOrders[0];
  expect(po, "there is a purchase order on its way").toBeDefined();
  const stockBefore = (await api.get(`/inventory/${po.sku}`)).onHand;
  await signIn(page, STAFF, "/#/inventory");
  await page.getByRole("button", { name: `Mark received: ${po.sku}` }).click();
  await expect(page.getByText(`Received ${po.qty} × ${po.sku}`)).toBeVisible();
  expect((await api.get(`/inventory/${po.sku}`)).onHand).toBe(stockBefore + po.qty);
  await expect(page.getByRole("button", { name: `Mark received: ${po.sku}` })).toHaveCount(0);
});

test("the stock table can show only what needs attention, and can be searched", async ({ page }) => {
  await signIn(page, STAFF, "/#/inventory");
  const table = page.getByRole("region", { name: "Stock" });
  await expect(table.locator("tbody tr").first()).toBeVisible();
  const total = await table.locator("tbody tr").count();
  await table.getByLabel("Needs attention only").check();
  const attention = await table.locator("tbody tr").count();
  expect(attention).toBeGreaterThan(0);
  expect(attention).toBeLessThan(total);
  await expect(table.locator(".badge-stock-ok")).toHaveCount(0);
  await table.getByLabel("Needs attention only").uncheck();
  await table.getByLabel("Search stock").fill("tee");
  await expect(table.locator("tbody tr")).not.toHaveCount(0);
  for (const row of await table.locator("tbody tr").all()) await expect(row).toContainText(/tee/i);
  await table.getByLabel("Search stock").fill("zzzz-nothing");
  await expect(table.getByText("Nothing matches.")).toBeVisible();
});
