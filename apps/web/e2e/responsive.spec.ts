import { expect, test } from "@playwright/test";
import { ADMIN, signIn } from "./support";

const SCREENS = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 } };
const PAGES = [["Overview", "/"], ["Orders", "/#/orders"], ["Products", "/#/products"], ["Customers", "/#/customers"], ["Promotions", "/#/promotions"], ["Inventory", "/#/inventory"], ["Activity", "/#/activity"]] as const;

for (const [device, size] of Object.entries(SCREENS)) {
  test.describe(`on a ${device}`, () => {
    test.use({ viewport: size });

    for (const [name, route] of PAGES) {
      test(`${name} never scrolls sideways`, async ({ page }) => {
        await signIn(page, ADMIN, route);
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(300);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${name} is ${overflow}px wider than the screen`).toBeLessThanOrEqual(1);
      });
    }

    test("the menu, the refresh button and the main action are all reachable", async ({ page }) => {
      await signIn(page, ADMIN);
      for (const link of ["Dashboard", "Orders", "Products", "Customers", "Promotions", "Inventory", "Activity"]) {
        await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: link })).toBeVisible();
      }
      await expect(page.getByRole("button", { name: /Refresh all figures/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Notifications/ })).toBeVisible();
      await expect(page.getByRole("link", { name: /New product/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Log out/ })).toBeVisible();
    });
  });
}

test.describe("on a phone, the overview stacks into one column", () => {
  test.use({ viewport: SCREENS.phone });
  test("the four cards sit one above another", async ({ page }) => {
    await signIn(page, ADMIN);
    const boxes = await page.locator(".kpi").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; }));
    expect(boxes).toHaveLength(4);
    expect(new Set(boxes.map((b) => b.x)).size).toBe(1);
    expect(boxes.map((b) => b.y)).toEqual([...boxes.map((b) => b.y)].sort((a, b) => a - b));
  });
});
