import { expect, test } from "@playwright/test";
import { apiFor, signIn, STAFF } from "./support";

const short = (id: string) => id.slice(-8);

test("the status tabs filter the list", async ({ page }) => {
  await signIn(page, STAFF, "/#/orders");
  await expect(page.getByRole("row", { name: /^Open order/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Awaiting shipment" }).click();
  await expect(page.getByRole("button", { name: "Awaiting shipment" })).toHaveAttribute("aria-pressed", "true");
  const rows = page.getByRole("row", { name: /^Open order/ });
  await expect(rows.first()).toBeVisible();
  for (const row of await rows.all()) await expect(row.locator(".badge")).toHaveText("Paid");
});

test("an order opens with the keyboard, keeps focus inside, and Escape closes it", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const order = (await api.get("/orders?state=paid&limit=1")).orders[0];
  await signIn(page, STAFF, "/#/orders");
  const row = page.getByRole("row", { name: `Open order ${short(order.id)}` });
  await row.focus();
  await row.press("Enter");
  const dialog = page.getByRole("dialog", { name: `Order ${short(order.id)}` });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/orders/${order.id}$`));
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), `focus after ${i + 1} Tabs`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/#\/orders$/);
});

test("shipping a paid order really ships it, and the books still balance", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const order = (await api.get("/orders?state=paid&limit=1")).orders[0];
  await signIn(page, STAFF, `/#/orders/${order.id}`);
  const dialog = page.getByRole("dialog", { name: `Order ${short(order.id)}` });
  await expect(dialog.getByText(order.customerEmail)).toBeVisible();
  await dialog.getByRole("button", { name: "Mark as shipped" }).dblclick(); // a double click ships once
  await expect(page.getByText("Marked as shipped")).toBeVisible();
  expect((await api.get(`/orders/${order.id}`)).history.filter((h: any) => h.to === "fulfilled")).toHaveLength(1);
  expect((await api.get(`/orders/${order.id}`)).state).toBe("fulfilled");
  expect((await api.get("/admin/reconciliation")).balanced).toBe(true);
  await expect(dialog.getByRole("button", { name: "Process a return" })).toBeVisible();
});

test("cancelling a paid order asks first, then refunds it in full", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const order = (await api.get("/orders?state=paid&limit=1")).orders[0];
  await signIn(page, STAFF, `/#/orders/${order.id}`);
  const dialog = page.getByRole("dialog", { name: `Order ${short(order.id)}` });
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(dialog.getByRole("alertdialog", { name: "Confirm cancel" })).toContainText("in full?");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  expect((await api.get(`/orders/${order.id}`)).state).toBe("paid"); // backing out changed nothing
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await dialog.getByRole("button", { name: "Yes, cancel" }).click();
  await expect(page.getByText("Order cancelled")).toBeVisible();
  expect((await api.get(`/orders/${order.id}`)).state).toBe("cancelled");
  expect((await api.get(`/orders/${order.id}/refunds`)).refunded.amount).toBe(order.payable.amount);
  expect((await api.get("/admin/reconciliation")).balanced).toBe(true);
});

test("processing a return refunds the item, puts it back on the shelf, and keeps the books balanced", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const order = (await api.get("/orders?state=fulfilled&limit=1")).orders[0];
  const line = order.lines[0];
  const stockBefore = (await api.get(`/inventory/${line.sku}`)).onHand;
  const refundedBefore = (await api.get(`/orders/${order.id}/refunds`)).refunded.amount;
  await signIn(page, STAFF, `/#/orders/${order.id}`);
  const dialog = page.getByRole("dialog", { name: `Order ${short(order.id)}` });
  await dialog.getByRole("button", { name: "Process a return" }).click();
  const submit = dialog.getByRole("button", { name: "Refund selected items" });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel(`Units of ${line.sku} coming back`).fill(String(line.qty + 1));
  await expect(submit).toBeDisabled(); // more than were bought
  await dialog.getByLabel(`Units of ${line.sku} coming back`).fill("1");
  await submit.click();
  await expect(page.getByText(/^Refunded \$/)).toBeVisible();
  expect((await api.get(`/orders/${order.id}/refunds`)).refunded.amount).toBeGreaterThan(refundedBefore);
  expect((await api.get(`/inventory/${line.sku}`)).onHand).toBe(stockBefore + 1);
  expect((await api.get("/admin/reconciliation")).balanced).toBe(true);
});
