import { expect, test } from "@playwright/test";
import { ADMIN, CUSTOMER, signIn, STAFF, watch } from "./support";

test("the site asks for a sign-in first, and a wrong password is refused clearly", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(STAFF.email);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("email or password is incorrect");
  expect(await page.evaluate(() => sessionStorage.getItem("marketflow.token"))).toBeNull();
  expect(seen.errors).toEqual([]);
  expect(seen.failed).toEqual(["POST /auth/login 401"]); // the one refusal we caused on purpose
});

test("staff sign in with Enter, stay signed in after a reload, and signing out forgets them", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill(STAFF.email);
  await page.getByLabel("Password").fill(STAFF.password);
  await page.getByLabel("Password").press("Enter");
  await expect(page.getByRole("heading", { name: "Store Overview" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Store Overview" })).toBeVisible();
  await page.getByRole("button", { name: /Log out/ }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible(); // still signed out after a reload
});

test("a customer account is turned away from the dashboard", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill(CUSTOMER.email);
  await page.getByLabel("Password").fill(CUSTOMER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("an administrator signs in and sees who they are", async ({ page }) => {
  await signIn(page, ADMIN);
  await expect(page.getByText(ADMIN.email)).toBeVisible();
});

test("an address that does not exist says so", async ({ page }) => {
  await signIn(page, STAFF, "/#/nowhere");
  await expect(page.getByText("Page not found")).toBeVisible();
  await page.getByRole("link", { name: "Back to the dashboard" }).click();
  await expect(page.getByRole("heading", { name: "Store Overview" })).toBeVisible();
});
