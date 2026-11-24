import { expect, test } from "@playwright/test";
import { apiFor, signIn, STAFF } from "./support";

test("the customer list matches the server, pages, and searches by email", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const first = await api.get("/admin/customers?limit=15&offset=0&sort=recent");
  await signIn(page, STAFF, "/#/customers");
  await expect(page.getByText(`Showing 1–15 of ${first.total}`)).toBeVisible();
  const rows = page.getByRole("row", { name: /^Open / });
  await expect(rows).toHaveCount(15);
  await expect(rows.first()).toHaveAttribute("aria-label", `Open ${first.customers[0].email}`);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText(/Showing 16–30/)).toBeVisible();
  await page.getByLabel("Search customers").fill("CUSTOMER00");
  await expect(page.getByText("Showing 1–9 of 9")).toBeVisible();
  await page.getByLabel("Search customers").fill("%");
  await expect(page.getByText("No customers match.")).toBeVisible();
});

test("filtering by group agrees with the dashboard's Customer Segments card", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const card = await api.get("/admin/analytics/customer-segments");
  await signIn(page, STAFF, "/#/customers");
  for (const key of ["loyal", "none"]) {
    await page.getByRole("combobox", { name: "Customer group" }).selectOption(key);
    const count = card.segments.find((s: any) => s.key === key).count;
    await expect(page.getByText(new RegExp(`of ${count}$`))).toBeVisible();
  }
});

test("a customer opens with what they spent, and an order link jumps to that order", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const top = (await api.get("/admin/customers?sort=spend&limit=1")).customers[0];
  const detail = await api.get(`/admin/customers/${top.id}`);
  await signIn(page, STAFF, "/#/customers");
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("spend");
  await page.getByRole("row", { name: `Open ${top.email}` }).click();
  const dialog = page.getByRole("dialog", { name: top.email });
  await expect(dialog.getByText("Total spent").locator("..")).toContainText("$");
  await expect(dialog.getByText("Orders paid").locator("..")).toContainText(String(top.paidOrders));
  const order = detail.orders[0];
  await dialog.getByRole("link", { name: `Open order ${order.id.slice(-8)}` }).click();
  await expect(page.getByRole("dialog", { name: `Order ${order.id.slice(-8)}` })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/orders/${order.id}$`));
});

test("a customer's address works as a link, and Escape goes back to the list", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const some = (await api.get("/admin/customers?segment=first&limit=1")).customers[0];
  await signIn(page, STAFF, `/#/customers/${some.id}`);
  await expect(page.getByRole("dialog", { name: some.email })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/customers$/);
});
