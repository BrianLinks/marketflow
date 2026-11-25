import { expect, test } from "@playwright/test";
import { ADMIN, apiFor, signIn } from "./support";

// Regenerates the pictures in docs/screenshots from the real, seeded app. Skipped in normal runs.
//   PowerShell:  $env:SCREENSHOTS = "1"; npm run e2e -w @marketflow/web -- screenshots
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to regenerate the documentation screenshots");
test.use({ viewport: { width: 1280, height: 800 } });

const OUT = "../../docs/screenshots";
const shot = async (page: import("@playwright/test").Page, name: string, full = false) => {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500); // let the chart and meters settle
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full, animations: "disabled" });
};

test("take the documentation screenshots", async ({ page, request }) => {
  test.setTimeout(120_000);
  const api = await apiFor(request, ADMIN);

  // Make the activity log worth looking at: a few real changes by an administrator.
  const product = (await api.get("/admin/products?limit=100")).products[0];
  await request.patch(`/variants/${product.variants[0].sku}/price`, { headers: { authorization: `Bearer ${(await (await request.post("/auth/login", { data: ADMIN })).json()).token}` }, data: { priceMinor: product.variants[0].price.amount + 150 } });
  await api.post("/admin/promotions", { name: "Winter sale", code: "WINTER15", priority: 0, effect: { type: "percent", bps: 1500, target: { kind: "all" } } });
  const po = (await api.get("/admin/purchase-orders?status=ordered")).purchaseOrders[0];
  if (po) await api.post(`/admin/purchase-orders/${po.id}/receive`);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await shot(page, "00-sign-in");

  await signIn(page, ADMIN);
  await expect(page.getByRole("img", { name: /Net sales by day/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Inventory Warnings" })).toBeVisible();
  await shot(page, "01-overview");

  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
  await shot(page, "02-notifications");
  await page.keyboard.press("Escape");

  await page.goto("/#/orders");
  await expect(page.getByRole("row", { name: /^Open order/ }).first()).toBeVisible();
  await shot(page, "03-orders");
  await page.getByRole("row", { name: /^Open order/ }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shot(page, "04-order-detail");
  await page.keyboard.press("Escape");

  await page.goto("/#/inventory");
  await expect(page.getByRole("region", { name: "Stock" }).locator("tbody tr").first()).toBeVisible();
  await shot(page, "05-inventory");

  await page.goto("/#/products");
  await expect(page.getByRole("row").nth(1)).toBeVisible();
  await page.getByRole("button", { name: /^Show versions of/ }).first().click();
  await shot(page, "06-products");

  await page.goto("/#/customers");
  await expect(page.getByRole("row", { name: /^Open / }).first()).toBeVisible();
  await shot(page, "07-customers");

  await page.goto("/#/promotions");
  await expect(page.getByText("Welcome 10%")).toBeVisible();
  await shot(page, "08-promotions");
  await page.getByRole("button", { name: /New promotion/ }).click();
  await expect(page.getByRole("dialog", { name: "New promotion" })).toBeVisible();
  await shot(page, "09-new-promotion");
  await page.keyboard.press("Escape");

  await page.goto("/#/activity");
  await expect(page.getByText("Price changed").first()).toBeVisible();
  await shot(page, "10-activity");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/");
  await expect(page.getByRole("img", { name: /Net sales by day/ })).toBeVisible();
  await shot(page, "11-phone-overview");
});
