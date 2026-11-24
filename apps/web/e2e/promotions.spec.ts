import { expect, test } from "@playwright/test";
import { ADMIN, apiFor, CUSTOMER, signIn, STAFF } from "./support";

const row = (page: import("@playwright/test").Page, name: string) => page.getByRole("row").filter({ has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });

test("staff can look at promotions but are told they cannot change them", async ({ page }) => {
  await signIn(page, STAFF, "/#/promotions");
  await expect(page.getByText("Welcome 10%")).toBeVisible();
  await expect(page.getByText("Only administrators can change promotions.")).toBeVisible();
  await expect(page.getByRole("button", { name: /New promotion/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Pause|Edit|Delete) / })).toHaveCount(0);
});

test("an administrator creates a promotion with dates and limits, and everything arrives as typed", async ({ page, request }) => {
  const api = await apiFor(request, ADMIN);
  await signIn(page, ADMIN, "/#/promotions");
  await page.getByRole("button", { name: /New promotion/ }).click();
  const dialog = page.getByRole("dialog", { name: "New promotion" });
  await dialog.getByLabel("Name", { exact: true }).fill("Winter sale");
  await dialog.getByLabel(/Coupon code/).fill("WINTER15");
  await dialog.getByLabel("Percent off").fill("15");
  await dialog.getByLabel("Minimum spend").fill("40");
  await dialog.getByLabel("Total uses").fill("500");
  await dialog.getByLabel("First day").fill("2031-12-01");
  await dialog.getByLabel(/Last day/).fill("2031-12-31");
  await dialog.getByRole("button", { name: "Create promotion" }).click();
  await expect(page.getByText("Added Winter sale")).toBeVisible();
  const made = (await api.get("/admin/promotions")).promotions.find((p: any) => p.name === "Winter sale");
  expect(made).toMatchObject({
    code: "WINTER15", status: "scheduled", minSubtotalMinor: 4000, maxUses: 500,
    startsAt: "2031-12-01T00:00:00.000Z", endsAt: "2032-01-01T00:00:00.000Z", effect: { type: "percent", bps: 1500, target: { kind: "all" } },
  });
  await expect(row(page, "Winter sale")).toContainText("1 Dec 2031 – 31 Dec 2031");
  await expect(row(page, "Winter sale").getByText("Scheduled")).toBeVisible();
});

test("a form with mistakes lists every one of them and sends nothing", async ({ page, request }) => {
  const api = await apiFor(request, ADMIN);
  const before = (await api.get("/admin/promotions")).promotions.length;
  await signIn(page, ADMIN, "/#/promotions");
  await page.getByRole("button", { name: /New promotion/ }).click();
  const dialog = page.getByRole("dialog", { name: "New promotion" });
  await dialog.getByRole("button", { name: "Create promotion" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Give the promotion a name.");
  await dialog.getByLabel("Name", { exact: true }).fill("Oops");
  await dialog.getByLabel("Percent off").fill("150");
  await dialog.getByLabel("First day").fill("2032-05-10");
  await dialog.getByLabel(/Last day/).fill("2032-05-01");
  await dialog.getByRole("button", { name: "Create promotion" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The last day cannot be before the first day.");
  expect((await api.get("/admin/promotions")).promotions).toHaveLength(before);
  await dialog.getByLabel("Percent off").fill("10");
  await dialog.getByLabel(/Coupon code/).fill("welcome10"); // already taken, in another case
  await dialog.getByLabel("First day").fill("");
  await dialog.getByLabel(/Last day/).fill("");
  await dialog.getByRole("button", { name: "Create promotion" }).click();
  await expect(dialog.getByText(/duplicate code/i)).toBeVisible(); // the server's own reason
  await expect(dialog).toBeVisible(); // and nothing typed is lost
});

test("a coupon an admin creates really discounts a customer's cart, and stops when paused", async ({ page, request }) => {
  const admin = await apiFor(request, ADMIN);
  const customer = await apiFor(request, CUSTOMER);
  await signIn(page, ADMIN, "/#/promotions");
  await page.getByRole("button", { name: /New promotion/ }).click();
  const dialog = page.getByRole("dialog", { name: "New promotion" });
  await dialog.getByLabel("Name", { exact: true }).fill("Flash 20");
  await dialog.getByLabel(/Coupon code/).fill("FLASH20");
  await dialog.getByLabel("Percent off").fill("20");
  await dialog.getByRole("button", { name: "Create promotion" }).click();
  await expect(page.getByText("Added Flash 20")).toBeVisible();

  const stock = (await admin.get("/admin/stock")).items.find((i: any) => i.available >= 5);
  const cart = (await customer.post("/orders")).body.id;
  await customer.post(`/orders/${cart}/items`, { sku: stock.sku, qty: 2 });
  const quote = async () => (await customer.post(`/orders/${cart}/quote`, { region: "KE", shippingMethodId: "standard", couponCodes: ["FLASH20"] })).body;
  const live = await quote();
  expect(live.rejectedCodes).toEqual([]);
  expect(live.discountTotal.amount).toBeGreaterThan(0);
  expect(Math.abs(live.discountTotal.amount - Math.round(live.subtotal.amount * 0.2))).toBeLessThanOrEqual(1); // 20% of the cart

  await page.getByRole("button", { name: "Pause Flash 20" }).click();
  await expect(page.getByText("Flash 20 is now paused")).toBeVisible();
  const paused = await quote();
  expect(paused.discountTotal.amount).toBe(0);
  expect(paused.rejectedCodes).toHaveLength(1);

  await page.getByRole("button", { name: "Resume Flash 20" }).click();
  await expect(page.getByText("Flash 20 is now on")).toBeVisible();
  expect((await quote()).discountTotal.amount).toBe(live.discountTotal.amount);
});

test("editing keeps the promotion's identity and shows its terms first", async ({ page, request }) => {
  const api = await apiFor(request, ADMIN);
  const made = (await api.post("/admin/promotions", { name: "To edit", code: "EDITME", priority: 0, minSubtotalMinor: 2500, startsAt: "2031-06-01T00:00:00.000Z", endsAt: "2031-07-01T00:00:00.000Z", effect: { type: "percent", bps: 1000, target: { kind: "all" } } })).body;
  await signIn(page, ADMIN, "/#/promotions");
  await page.getByRole("button", { name: "Edit To edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit To edit" });
  await expect(dialog.getByLabel("Percent off")).toHaveValue("10");
  await expect(dialog.getByLabel("Minimum spend")).toHaveValue("25.00");
  await expect(dialog.getByLabel(/Last day/)).toHaveValue("2031-06-30"); // shown as the last day it is on
  await dialog.getByLabel("Name", { exact: true }).fill("Edited");
  await dialog.getByLabel("Percent off").fill("12.5");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved Edited")).toBeVisible();
  const after = (await api.get("/admin/promotions")).promotions.find((p: any) => p.id === made.id);
  expect(after).toMatchObject({ name: "Edited", code: "EDITME", effect: { bps: 1250 }, endsAt: "2031-07-01T00:00:00.000Z" });
});

test("an unused promotion can be deleted after asking; a used one cannot", async ({ page, request }) => {
  const api = await apiFor(request, ADMIN);
  const made = (await api.post("/admin/promotions", { name: "Short lived", code: "SHORT1", priority: 0, effect: { type: "percent", bps: 500, target: { kind: "all" } } })).body;
  const used = (await api.get("/admin/promotions")).promotions.find((p: any) => p.orders > 0);
  expect(used, "the seeded shop has a promotion that orders used").toBeDefined();
  await signIn(page, ADMIN, "/#/promotions");
  await page.getByRole("button", { name: "Delete Short lived" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Keep it" }).click();
  expect(await api.status("GET", "/admin/promotions")).toBe(200);
  expect((await api.get("/admin/promotions")).promotions.some((p: any) => p.id === made.id)).toBe(true);
  await page.getByRole("button", { name: "Delete Short lived" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Yes, delete it" }).click();
  await expect(page.getByText("Deleted Short lived")).toBeVisible();
  expect((await api.get("/admin/promotions")).promotions.some((p: any) => p.id === made.id)).toBe(false);
  await expect(page.getByRole("button", { name: `Delete ${used.name}` })).toBeDisabled();
  expect(await api.status("DELETE", `/admin/promotions/${used.id}`)).toBe(409);
});
