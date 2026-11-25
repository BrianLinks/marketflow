import { expect, test } from "@playwright/test";
import { apiFor, signIn, STAFF, watch } from "./support";

const monthLabel = (offsetMonths = 0) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offsetMonths, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
};

test("the key figures on the cards match what the server says", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  await signIn(page);
  const kpis = await api.get("/admin/analytics/kpis");
  const card = (label: string) => page.locator(".kpi", { hasText: label });
  await expect(card("Products live").locator("strong")).toHaveText(String(kpis.productsLive.value));
  await expect(card("Products live")).toContainText(`${kpis.productsLive.skus} SKUs on sale`);
  await expect(card("Low stock items").locator("strong")).toHaveText(String(kpis.lowStock.count));
  await expect(card("Orders awaiting").locator("strong")).toHaveText(String(kpis.ordersAwaiting.count));
  await expect(card("Monthly revenue").locator("strong")).toContainText("$");
});

test("the sales chart shows this month, steps back a month, and shows a day's sales when you point at it", async ({ page }) => {
  await signIn(page);
  const chart = page.getByRole("region", { name: "Sales Trends" });
  await expect(chart.getByText(monthLabel(0), { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: new RegExp(`Net sales by day, ${monthLabel(0)}`) })).toBeVisible();
  await chart.getByRole("button", { name: "Previous month" }).click();
  await expect(chart.getByText(monthLabel(-1), { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: new RegExp(`Net sales by day, ${monthLabel(-1)}`) })).toBeVisible();
  // Point at a day that has sales. Which days those are depends on today's date, so look for one rather than assuming.
  const bars = chart.locator("svg.chart rect.bar");
  const withSales = await bars.evaluateAll((els) => els.findIndex((e) => Number(e.getAttribute("height")) > 2));
  expect(withSales, "last month has at least one day with sales").toBeGreaterThanOrEqual(0);
  await bars.nth(withSales).hover();
  await expect(chart.getByRole("status")).toContainText(/\$[\d,.]+/);
});

test("downloading the month gives a CSV with one line per day", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("img", { name: /Net sales by day/ })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^sales-\d{4}-\d{2}\.csv$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const lines = Buffer.concat(chunks).toString("utf8").split("\r\n");
  expect(lines[0]).toBe("Date,Net sales,Paid orders");
  expect(lines.length).toBeGreaterThanOrEqual(29); // a header plus 28 to 31 days
  expect(lines[1]).toMatch(/^\d{4}-\d{2}-01,-?\d+\.\d{2},\d+$/);
});

test("the promotion card changes its window, and the pricing rules open in a dialog that Escape closes", async ({ page }) => {
  await signIn(page);
  const promo = page.getByRole("region", { name: "Promotion Performance" });
  await expect(promo.getByText("Coupon usage")).toBeVisible();
  const requested = page.waitForRequest((r) => r.url().includes("/admin/analytics/promotions?days=30"));
  await promo.getByRole("combobox", { name: "Time window" }).selectOption("30");
  await requested;
  const open = promo.getByRole("button", { name: /View pricing rules/ });
  await open.focus();
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Pricing rules" });
  await expect(dialog.getByText("Welcome 10%")).toBeVisible();
  await expect(dialog.getByText("WELCOME10")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test("customer segments account for every customer exactly once", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  await signIn(page);
  const region = page.getByRole("region", { name: "Customer Segments" });
  const card = await api.get("/admin/analytics/customer-segments");
  await expect(region).toContainText(`${card.total} customers`);
  await expect(region.getByRole("listitem")).toHaveCount(4);
  expect(card.segments.reduce((n: number, s: any) => n + s.count, 0)).toBe(card.total);
});

test("browsing every page produces no script errors and no failed requests", async ({ page }) => {
  const seen = watch(page);
  await signIn(page);
  for (const [name, heading] of [["Orders", "Orders"], ["Products", "Products"], ["Customers", "Customers"], ["Promotions", "Promotions"], ["Inventory", "Inventory"], ["Dashboard", "Store Overview"]] as const) {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await page.waitForLoadState("networkidle");
  }
  expect(seen.errors).toEqual([]);
  expect(seen.failed).toEqual([]);
});
