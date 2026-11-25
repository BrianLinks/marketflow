import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiFor, signIn, STAFF } from "./support";

/** Scans the page as it is now and fails on anything axe rates serious or critical, listing exactly what and where. */
async function scan(page: Page, what: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const report = bad
    .map((v) => {
      const extra = v.id === "color-contrast" ? v.nodes.slice(0, 4).map((n) => { const d = (n.any[0]?.data ?? {}) as Record<string, unknown>; return `${d.fgColor} on ${d.bgColor} = ${d.contrastRatio}:1`; }).join("; ") : "";
      return `${v.id} (${v.impact}): ${v.help}\n    at: ${v.nodes.slice(0, 4).map((n) => n.target.join(" ")).join(" | ")}${extra ? `\n    ${extra}` : ""}`;
    })
    .join("\n");
  expect(report, `${what} has accessibility problems`).toBe("");
}

test("the sign-in page has no serious accessibility problems", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await scan(page, "the sign-in page");
});

for (const [name, route, heading] of [
  ["Overview", "/", "Store Overview"], ["Orders", "/#/orders", "Orders"], ["Products", "/#/products", "Products"],
  ["Customers", "/#/customers", "Customers"], ["Promotions", "/#/promotions", "Promotions"], ["Inventory", "/#/inventory", "Inventory"], ["Activity", "/#/activity", "Activity"],
] as const) {
  test(`${name} has no serious accessibility problems`, async ({ page }) => {
    await signIn(page, ADMIN, route);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await scan(page, `the ${name} page`);
  });
}

test("the dialogs have no serious accessibility problems", async ({ page, request }) => {
  const api = await apiFor(request, STAFF);
  const order = (await api.get("/orders?state=fulfilled&limit=1")).orders[0];
  const customer = (await api.get("/admin/customers?limit=1")).customers[0];
  await signIn(page, ADMIN, `/#/orders/${order.id}`);
  await expect(page.getByRole("dialog").getByText("History")).toBeVisible();
  await scan(page, "the order dialog");
  await page.getByRole("button", { name: "Process a return" }).click();
  await expect(page.getByRole("button", { name: "Refund selected items" })).toBeVisible();
  await scan(page, "the return form");
  await page.goto(`/#/customers/${customer.id}`);
  await expect(page.getByRole("dialog", { name: customer.email })).toBeVisible();
  await expect(page.getByText("Total spent")).toBeVisible();
  await scan(page, "the customer dialog");
  await page.goto("/#/promotions");
  await page.getByRole("button", { name: /New promotion/ }).click();
  await expect(page.getByRole("dialog", { name: "New promotion" })).toBeVisible();
  await scan(page, "the new promotion form");
  await page.goto("/#/products/new");
  await expect(page.getByRole("dialog", { name: "New product" })).toBeVisible();
  await scan(page, "the new product form");
});

test("the notification panel has no serious accessibility problems", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Notifications" }).getByRole("listitem").first()).toBeVisible();
  await scan(page, "the notification panel");
});
