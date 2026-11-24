/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// While developing, the page runs on Vite's server and asks the API (started separately on port 3000) for data.
const api = "http://127.0.0.1:3000";
const proxied = ["/auth", "/admin", "/orders", "/products", "/categories", "/inventory", "/shipping-methods", "/variants", "/health"];

// The integration tests run the real API in-process, which needs Node's built-in SQLite. The test runner's
// browser-like mode refuses to load it, so while testing the import is pointed at a small shim (see test/).
const sqliteShim = fileURLToPath(new URL("./test/node-sqlite-shim.ts", import.meta.url));
const nodeSqliteForTests = {
  name: "node-sqlite-for-tests",
  enforce: "pre" as const,
  resolveId: (id: string) => (process.env.VITEST && id === "node:sqlite" ? sqliteShim : null),
};

export default defineConfig({
  plugins: [nodeSqliteForTests, react()],
  build: { outDir: "dist", sourcemap: false },
  server: { proxy: Object.fromEntries(proxied.map((p) => [p, api])) },
  // The browser tests in e2e/ are run by Playwright, not by this runner.
  test: { environment: "jsdom", setupFiles: ["./test/setup.ts"], css: false, exclude: ["e2e/**", "node_modules/**"] },
});
