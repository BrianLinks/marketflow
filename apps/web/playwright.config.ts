import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3994);

/**
 * Browser tests: a real browser drives the real dashboard against the real API on a throwaway, freshly seeded
 * database (see apps/api/scripts/e2e-server.ts). One-time setup on your machine: npx playwright install chromium
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false, // the tests share one seeded shop, so they run one at a time
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Escape hatch for machines where Playwright cannot download its own browser (set to any Chromium).
    ...(process.env.E2E_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH, args: ["--no-sandbox"] } } : {}),
  },
  webServer: {
    command: "npm run build -w @marketflow/web && npm run e2e:server -w @marketflow/api",
    cwd: "../..",
    url: `http://127.0.0.1:${port}/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { E2E_PORT: String(port) },
  },
});
