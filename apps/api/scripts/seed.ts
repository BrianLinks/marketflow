// Fills an EMPTY database with 60 days of realistic demo data, played through the real services.
// Usage: npm run seed -w @marketflow/api [-- --days 60 --customers 90 --seed 1]
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { openDatabase } from "@marketflow/storage";
import { loadConfig } from "../src/config.js";
import { seedDemoData } from "../src/seed.js";

const args = process.argv.slice(2);
const flag = (name: string): number | undefined => {
  const i = args.indexOf(`--${name}`);
  const value = i >= 0 ? Number(args[i + 1]) : undefined;
  if (i >= 0 && (value === undefined || !Number.isInteger(value) || value <= 0)) {
    console.error(`--${name} needs a positive whole number`);
    process.exit(1);
  }
  return value;
};

const config = loadConfig(process.env);
if (config.env === "production") {
  console.error("Refusing to put demo data into a production database.");
  process.exit(1);
}
if (config.databasePath !== ":memory:") mkdirSync(dirname(config.databasePath), { recursive: true });
const db = openDatabase(config.databasePath);

const days = flag("days");
const customers = flag("customers");
const seed = flag("seed");
const summary = await seedDemoData(db, {
  currency: config.storeCurrency,
  ...(days === undefined ? {} : { days }),
  ...(customers === undefined ? {} : { customers }),
  ...(seed === undefined ? {} : { seed }),
});
db.close();

const money = (n: number) => `${(n / 100).toFixed(2)} ${config.storeCurrency}`;
console.log(`\nSeeded ${summary.days} days into ${config.databasePath}`);
console.log(`  ${summary.products} products, ${summary.skus} SKUs, ${summary.customers} customers`);
console.log(`  orders by state: ${JSON.stringify(summary.ordersByState)}`);
console.log(`  net sales: ${money(summary.netSales)}`);
console.log(`  purchase orders: ${summary.purchaseOrders.received} received, ${summary.purchaseOrders.ordered} still on their way`);
console.log(`  books balanced: ${summary.books.balanced}${summary.books.problems.length ? ` (${summary.books.problems.join("; ")})` : ""}`);
console.log(`\nSign in as the admin you created with ADMIN_EMAIL / ADMIN_PASSWORD, or try:`);
console.log(`  staff     ${summary.logins.staff}`);
console.log(`  customer  ${summary.logins.customer}`);
console.log(`  password  ${summary.logins.password}   (demo data only)`);
