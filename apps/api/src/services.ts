import type { DatabaseSync } from "node:sqlite";
import { InventoryService } from "@marketflow/inventory";
import { OrderService } from "@marketflow/orders";
import {
  SqliteCatalogRepository,
  SqliteInventoryStore,
  SqliteOrderRepository,
  SqlitePricingSettings,
  SqlitePromotionUsage,
  SqliteUserRepository,
} from "@marketflow/storage";
import { hashPassword } from "./auth/passwords.js";
import type { AppConfig } from "./config.js";
import { SimulatedPayments } from "./payments.js";

export interface Services {
  readonly users: SqliteUserRepository;
  readonly catalog: SqliteCatalogRepository;
  readonly inventory: InventoryService;
  readonly orders: OrderService;
  readonly orderRepo: SqliteOrderRepository;
  readonly usage: SqlitePromotionUsage;
  readonly settings: SqlitePricingSettings;
  readonly payments: SimulatedPayments;
  readonly clock: () => Date;
}

export function createServices(db: DatabaseSync, clock: () => Date = () => new Date()): Services {
  const orderRepo = new SqliteOrderRepository(db);
  const inventory = new InventoryService(new SqliteInventoryStore(db), { clock });
  const payments = new SimulatedPayments();
  return {
    users: new SqliteUserRepository(db),
    catalog: new SqliteCatalogRepository(db),
    inventory,
    orders: new OrderService({ orders: orderRepo, inventory, payments, clock }),
    orderRepo,
    usage: new SqlitePromotionUsage(db),
    settings: new SqlitePricingSettings(db),
    payments,
    clock,
  };
}

/** Creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD, once. Does nothing if it already exists. */
export async function ensureAdmin(services: Services, config: AppConfig): Promise<boolean> {
  if (!config.adminEmail || !config.adminPassword) return false;
  if (await services.users.findByEmail(config.adminEmail)) return false;
  await services.users.create({
    id: `usr_${crypto.randomUUID()}`,
    email: config.adminEmail,
    role: "admin",
    passwordHash: await hashPassword(config.adminPassword),
    createdAt: services.clock(),
  });
  return true;
}
