import { expect, test } from "@playwright/test";
import { ADMIN, apiFor, signIn, STAFF } from "./support";

/** Brings back anything a test dismissed, so the next test starts from the same place. */
test.afterEach(async ({ request }) => {
  const api = await apiFor(request, STAFF);
  await api.post("/admin/notifications/restore");
});

async function alerts(request: import("@playwright/test").APIRequestContext) {
  const api = await apiFor(request, STAFF);
  const body = await api.get("/admin/notifications");
  expect(body.items.length, "the seeded shop has something that needs attention").toBeGreaterThan(0);
  return { api, body };
}

test("the bell counts what needs attention, and opens and closes from the keyboard", async ({ page, request }) => {
  const { body } = await alerts(request);
  await signIn(page, STAFF);
  const bell = page.getByRole("button", { name: `Notifications, ${body.items.length} need attention` });
  await expect(bell).toBeVisible();
  await bell.focus();
  await bell.press("Enter");
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(body.items.length);
  for (const [i, n] of body.items.entries()) {
    await expect(panel.getByRole("listitem").nth(i)).toContainText(n.title);
    await expect(panel.getByRole("listitem").nth(i).getByRole("link", { name: "View" })).toHaveAttribute("href", n.href);
  }
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();
});

test("dismissing one alert hides it for me, keeps it for others, and can be undone", async ({ page, request }) => {
  const { api, body } = await alerts(request);
  const admin = await apiFor(request, ADMIN);
  await signIn(page, STAFF);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  const first = body.items[0];
  await panel.getByRole("button", { name: `Dismiss: ${first.title}` }).click();
  await expect(panel.getByText(first.title, { exact: true })).toBeHidden();
  expect((await api.get("/admin/notifications")).dismissed).toBe(1);
  expect((await admin.get("/admin/notifications")).items.length).toBe(body.items.length); // an administrator still sees it
  await page.reload();
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByRole("dialog", { name: "Notifications" }).getByText(first.title, { exact: true })).toBeHidden(); // it stays dismissed
  await page.getByRole("button", { name: "Show 1 dismissed" }).click();
  await expect(page.getByRole("dialog", { name: "Notifications" }).getByText(first.title, { exact: true })).toBeVisible();
  expect((await api.get("/admin/notifications")).dismissed).toBe(0);
});

test("dismissing everything leaves a calm message and no count", async ({ page, request }) => {
  const { api, body } = await alerts(request);
  await signIn(page, STAFF);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  if (body.items.length > 1) await panel.getByRole("button", { name: "Dismiss all" }).click();
  else await panel.getByRole("button", { name: /^Dismiss:/ }).click();
  await expect(panel.getByText("Nothing needs your attention.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible(); // the count is gone
  expect((await api.get("/admin/notifications")).items).toEqual([]);
});

test("'View' goes to the right page and the panel closes behind it", async ({ page, request }) => {
  const { body } = await alerts(request);
  await signIn(page, STAFF);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await panel.getByRole("listitem").first().getByRole("link", { name: "View" }).click();
  await expect(page).toHaveURL(new RegExp(`${body.items[0].href.replace(/[/#]/g, (c: string) => `\\${c}`)}$`));
  await expect(panel).toBeHidden();
});

test("on a phone the panel fits on the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, STAFF);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const box = await page.getByRole("dialog", { name: "Notifications" }).boundingBox();
  expect(box).not.toBeNull();
  expect((box as { x: number }).x).toBeGreaterThanOrEqual(0);
  expect((box as { x: number; width: number }).x + (box as { width: number }).width).toBeLessThanOrEqual(390 + 1);
});
