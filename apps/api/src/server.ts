import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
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

const app = await buildApp({ config, services });
await app.listen({ port: config.port, host: config.host });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}
