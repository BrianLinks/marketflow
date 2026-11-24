import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@marketflow/storage";
import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createServices, ensureAdmin } from "./services.js";

let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}

if (config.databasePath !== ":memory:") mkdirSync(dirname(config.databasePath), { recursive: true });
const db = openDatabase(config.databasePath);
const services = createServices(db);
if (await ensureAdmin(services, config)) console.log(`created admin ${config.adminEmail}`);

const webDist = config.webDist ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const app = await buildApp({ config, services, ...(existsSync(webDist) ? { webRoot: webDist } : {}) });
if (!existsSync(webDist)) console.log("The dashboard is not built yet. Run: npm run build -w @marketflow/web");
await app.listen({ port: config.port, host: config.host });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}
