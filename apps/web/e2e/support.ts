import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const ADMIN = { email: "admin@e2e.test", password: "e2e-admin-password-1234" };
export const STAFF = { email: "staff@marketflow.test", password: "demo-password-1234" };
export const CUSTOMER = { email: "customer001@example.test", password: "demo-password-1234" };
type Who = { email: string; password: string };

/** Signs in through the real sign-in form and waits for the dashboard. */
export async function signIn(page: Page, who: Who = STAFF, route = "/"): Promise<void> {
  await page.goto(route);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

/** A direct line to the API, outside the page, for checking what really happened on the server. */
export async function apiFor(request: APIRequestContext, who: Who = ADMIN) {
  const login = await request.post("/auth/login", { data: { email: who.email, password: who.password } });
  expect(login.ok(), "the test account can sign in").toBe(true);
  const { token } = (await login.json()) as { token: string };
  const headers = { authorization: `Bearer ${token}` };
  let n = 0;
  const key = () => `e2e-${Date.now()}-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    get: async <T = any>(path: string): Promise<T> => {
      const r = await request.get(path, { headers });
      expect(r.ok(), `GET ${path}`).toBe(true);
      return (await r.json()) as T;
    },
    post: async <T = any>(path: string, data?: unknown): Promise<{ status: number; body: T }> => {
      const r = await request.post(path, { headers: { ...headers, "idempotency-key": key() }, ...(data === undefined ? {} : { data }) });
      return { status: r.status(), body: (await r.json()) as T };
    },
    status: async (method: "GET" | "DELETE", path: string) => (await request.fetch(path, { method, headers })).status(),
  };
}

/** Collects script errors and failed requests during a test so it can assert there were none beyond what it expects. */
export function watch(page: Page) {
  const errors: string[] = [];
  const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
  return { errors, failed };
}
