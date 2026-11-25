import type { DatabaseSync } from "node:sqlite";
import { InventoryService } from "@marketflow/inventory";
import { OrderService } from "@marketflow/orders";
import { ReturnService } from "@marketflow/refunds";
import {
  SqliteAnalytics,
  SqliteAudit,
  SqliteCatalogRepository,
  SqliteInventoryStore,
  SqliteJournal,
  SqliteNotificationState,
  SqliteOps,
  SqliteOrderRepository,
  SqlitePricingSettings,
  SqlitePromotionUsage,
  SqliteReturnStore,
  SqliteSettlementLog,
  SqliteUserRepository,
} from "@marketflow/storage";
import { hashPassword } from "./auth/passwords.js";
import { toPaidOrder } from "./books.js";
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
  readonly returns: ReturnService;
  readonly analytics: SqliteAnalytics;
  readonly ops: SqliteOps;
  readonly audit: SqliteAudit;
  readonly notificationState: SqliteNotificationState;
  readonly payments: SimulatedPayments;
  readonly clock: () => Date;
}

export function createServices(db: DatabaseSync, clock: () => Date = () => new Date()): Services {
  const orderRepo = new SqliteOrderRepository(db);
  const inventory = new InventoryService(new SqliteInventoryStore(db), { clock });

  // The payment provider writes to the settlement report; our books are checked against it.
  const settlements = new SqliteSettlementLog(db);
  const payments = new SimulatedPayments({ settlements, clock });
  const returns = new ReturnService({
    journal: new SqliteJournal(db),
    settlements,
    store: new SqliteReturnStore(db),
    restock: { receive: (sku, qty, ref) => inventory.receiveOnce(sku, qty, ref) },
    settleSales: false, // the provider already reported the charge
    clock,
  });

  const orders = new OrderService({
    orders: orderRepo,
    inventory,
    payments,
    clock,
    // The books follow the order. Each hook is idempotent, so a failed request can simply be repeated.
    hooks: {
      afterCharge: (order, charge) => returns.recordSale(`sale:${order.id}`, toPaidOrder(order, charge.amount)),
      afterFulfilled: (order) => returns.markFulfilled(`fulfilled:${order.id}`, order.id),
      afterCancelled: async (order) => {
        if (order.state === "paid") await returns.cancelPaidOrder(`cancel:${order.id}`, order.id);
      },
    },
  });

  return { users: new SqliteUserRepository(db), catalog: new SqliteCatalogRepository(db), inventory, orders, orderRepo, usage: new SqlitePromotionUsage(db), settings: new SqlitePricingSettings(db), returns, analytics: new SqliteAnalytics(db), ops: new SqliteOps(db), audit: new SqliteAudit(db), notificationState: new SqliteNotificationState(db), payments, clock };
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
