// Starts the real API and dashboard on a throwaway, freshly seeded database, for the browser tests.
// Nothing here touches your real data: the database lives in memory and disappears when this stops.
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@marketflow/storage";
import { hashPassword } from "../src/auth/passwords.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { seedDemoData } from "../src/seed.js";
import { createServices } from "../src/services.js";

export const E2E_ADMIN = { email: "admin@e2e.test", password: "e2e-admin-password-1234" };

const port = Number(process.env.E2E_PORT ?? 3994);
const config = loadConfig({
  NODE_ENV: "development",
  PORT: String(port),
  HOST: "127.0.0.1",
  DATABASE_PATH: ":memory:",
  JWT_SECRET: "e2e-only-secret-".padEnd(48, "x"),
  LOG_LEVEL: "warn",
  RATE_LIMIT_MAX: "100000", // tests sign in and click far faster than a person would
  AUTH_RATE_LIMIT_MAX: "1000",
});

const db = openDatabase(":memory:");
const summary = await seedDemoData(db, { days: 45, customers: 40, seed: 11 });
if (!summary.books.balanced) throw new Error("the seeded books do not balance");
const services = createServices(db);
await services.users.create({ id: "usr_e2e_admin", email: E2E_ADMIN.email, role: "admin", passwordHash: await hashPassword(E2E_ADMIN.password), createdAt: new Date() });

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const app = await buildApp({ config, services, webRoot });
await app.listen({ port, host: "127.0.0.1" });
console.log(`e2e server ready on http://127.0.0.1:${port} (${summary.customers} customers, ${Object.values(summary.ordersByState).reduce((a, b) => a + b, 0)} orders)`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));
