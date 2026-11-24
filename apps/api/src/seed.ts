import type { DatabaseSync } from "node:sqlite";
import { changePrice, createCategory, createProduct, createVariant, priceAt, type Variant } from "@marketflow/catalog";
import { InventoryError } from "@marketflow/inventory";
import { money } from "@marketflow/money";
import { OrderError } from "@marketflow/orders";
import { PricingError } from "@marketflow/pricing";
import { RefundError } from "@marketflow/refunds";
import { SqliteAnalytics } from "@marketflow/storage";
import { hashPassword } from "./auth/passwords.js";
import { DAY_MS, startOfDay } from "./dates.js";
import { HttpError } from "./errors.js";
import { type PricingSettings, settingsSchema } from "./pricing.js";
import { createServices, type Services } from "./services.js";
import { checkoutOrder, processReturn } from "./workflows.js";

export interface SeedOptions {
  /** The moment the story ends; the shop's records run from `days` days before this. */
  readonly now?: Date;
  readonly days?: number;
  readonly customers?: number;
  /** Same seed, same shop. */
  readonly seed?: number;
  readonly currency?: string;
  readonly password?: string;
}

export interface SeedSummary {
  readonly days: number;
  readonly customers: number;
  readonly products: number;
  readonly skus: number;
  readonly ordersByState: Record<string, number>;
  readonly netSales: number;
  readonly skippedFlows: Record<string, number>;
  readonly purchaseOrders: { ordered: number; received: number };
  readonly books: { balanced: boolean; problems: readonly string[] };
  readonly logins: { staff: string; customer: string; password: string };
}

class SeedClock {
  constructor(public t: Date) {}
  now = () => this.t;
  set(t: Date) {
    this.t = t;
  }
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

/** A small, fast, repeatable random number generator (mulberry32). */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ProductSpec {
  code: string;
  name: string;
  category: string;
  price: number;
  weight: number;
  tax?: "reduced";
  popularity: number;
  variants: Array<{ suffix: string; attr: string; value: string }>;
}

const CATALOG: ProductSpec[] = [
  { code: "TEE", name: "Everyday Tee", category: "Apparel", price: 1800, weight: 220, popularity: 10, variants: [{ suffix: "RED", attr: "colour", value: "Red" }, { suffix: "BLU", attr: "colour", value: "Blue" }, { suffix: "BLK", attr: "colour", value: "Black" }] },
  { code: "HOOD", name: "Fleece Hoodie", category: "Apparel", price: 4500, weight: 650, popularity: 5, variants: [{ suffix: "GRY", attr: "colour", value: "Grey" }, { suffix: "NVY", attr: "colour", value: "Navy" }] },
  { code: "CAP", name: "Canvas Cap", category: "Apparel", price: 1500, weight: 120, popularity: 4, variants: [{ suffix: "TAN", attr: "colour", value: "Tan" }, { suffix: "BLK", attr: "colour", value: "Black" }] },
  { code: "MUG", name: "Ceramic Mug", category: "Home", price: 1200, weight: 350, popularity: 9, variants: [{ suffix: "WHT", attr: "glaze", value: "White" }, { suffix: "SGE", attr: "glaze", value: "Sage" }] },
  { code: "CANDLE", name: "Soy Candle", category: "Home", price: 1600, weight: 400, popularity: 6, variants: [{ suffix: "VAN", attr: "scent", value: "Vanilla" }, { suffix: "CED", attr: "scent", value: "Cedar" }] },
  { code: "CUSH", name: "Linen Cushion", category: "Home", price: 2800, weight: 500, popularity: 3, variants: [{ suffix: "OAT", attr: "colour", value: "Oat" }, { suffix: "INK", attr: "colour", value: "Ink" }] },
  { code: "LAMP", name: "Brass Floor Lamp", category: "Home", price: 11900, weight: 4200, popularity: 1, variants: [{ suffix: "BRS", attr: "finish", value: "Brass" }, { suffix: "BLK", attr: "finish", value: "Black" }] },
  { code: "TOTE", name: "Canvas Tote", category: "Accessories", price: 2200, weight: 300, popularity: 8, variants: [{ suffix: "NAT", attr: "colour", value: "Natural" }, { suffix: "BLK", attr: "colour", value: "Black" }] },
  { code: "WALLET", name: "Leather Wallet", category: "Accessories", price: 5200, weight: 150, popularity: 3, variants: [{ suffix: "TAN", attr: "colour", value: "Tan" }, { suffix: "BLK", attr: "colour", value: "Black" }] },
  { code: "PIN", name: "Enamel Pin Set", category: "Accessories", price: 900, weight: 40, popularity: 7, variants: [{ suffix: "SET", attr: "set", value: "Classic" }] },
  { code: "NOTE", name: "A5 Notebook", category: "Stationery", price: 800, weight: 250, tax: "reduced", popularity: 11, variants: [{ suffix: "DOT", attr: "ruling", value: "Dotted" }, { suffix: "LIN", attr: "ruling", value: "Lined" }] },
  { code: "PEN", name: "Fountain Pen", category: "Stationery", price: 3400, weight: 90, tax: "reduced", popularity: 4, variants: [{ suffix: "BLK", attr: "colour", value: "Black" }, { suffix: "GRN", attr: "colour", value: "Green" }] },
  { code: "STICK", name: "Sticker Pack", category: "Stationery", price: 500, weight: 20, tax: "reduced", popularity: 9, variants: [{ suffix: "MIX", attr: "pack", value: "Mixed" }] },
];

// A few fast sellers start with too little stock so the inventory warnings have something real to show.
// Each recipe is a share of the period's expected demand: what they start with, what one reorder brings,
// and whether a second order is still on its way at the end.
const SHORT_STOCK: Record<string, { open: number; reorder: number; pending: boolean }> = {
  "TEE-RED": { open: 0.3, reorder: 0.45, pending: false },
  "MUG-WHT": { open: 0.25, reorder: 0.45, pending: false },
  "STICK-MIX": { open: 0.2, reorder: 0.3, pending: false },
  "TOTE-NAT": { open: 0.25, reorder: 0.4, pending: true },
  "NOTE-DOT": { open: 0.25, reorder: 0.4, pending: true },
};
/** Roughly how many of a product sell per day per unit of popularity in this shop. */
const SALES_PER_POPULARITY = 0.26;

const SETTINGS: PricingSettings = settingsSchema.parse({
  pricesIncludeTax: false,
  shippingTaxCategory: "standard",
  taxRules: [
    { name: "VAT", region: "KE", category: "standard", rateBps: 1600 },
    { name: "VAT reduced", region: "KE", category: "reduced", rateBps: 800 },
  ],
  shippingMethods: [{ id: "standard", name: "Standard delivery", regions: ["KE"], tiers: [{ upToGrams: 1000, feeMinor: 500 }, { upToGrams: 5000, feeMinor: 900 }, { upToGrams: 20000, feeMinor: 1800 }], freeOverNetMinor: 10000 }],
  promotions: [
    { id: "welcome10", name: "Welcome 10%", code: "WELCOME10", priority: 0, maxUsesPerCustomer: 1, effect: { type: "percent", bps: 1000, target: { kind: "all" } } },
    { id: "spring5", name: "Spring 5.00 off", code: "SPRING5", priority: 1, minSubtotalMinor: 5000, effect: { type: "fixed", amountMinor: 500, target: { kind: "all" } } },
  ],
  returns: { windowDays: 30, restockingFeeBps: 0, refundShippingOnFullReturn: true },
});

interface Customer {
  id: string;
  joinDay: number;
}

type Task = { at: Date; seq: number; run: () => Promise<void> };

const BUSINESS_ERRORS = [HttpError, OrderError, InventoryError, RefundError, PricingError];
const isBusinessError = (e: unknown): e is { code: string } => BUSINESS_ERRORS.some((c) => e instanceof c) && typeof (e as { code?: unknown }).code === "string";

/**
 * Plays out `days` days of a small shop's life through the real services: customers sign up, carts
 * fill and are abandoned, coupons are used, payments are approved or declined, orders ship, some are
 * cancelled or returned, and stock is reordered. The same seed always gives the same shop.
 */
export async function seedDemoData(db: DatabaseSync, options: SeedOptions = {}): Promise<SeedSummary> {
  const days = options.days ?? 60;
  const customerCount = options.customers ?? 90;
  const currency = options.currency ?? "USD";
  const password = options.password ?? "demo-password-1234";
  const now = options.now ?? new Date();
  const rand = makeRng(options.seed ?? 20260617);
  const start = new Date(startOfDay(now).getTime() - days * DAY_MS);

  const clock = new SeedClock(start);
  const services: Services = createServices(db, clock.now);
  const { catalog, inventory, orders, users, ops } = services;

  if ((await catalog.listProducts(1, 0)).length > 0) throw new Error("this database already has products; seed an empty one");

  let counter = 0;
  const key = (label: string) => `seed-${label}-${++counter}`;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
  const weighted = <T>(items: readonly T[], weight: (t: T) => number): T => {
    const total = items.reduce((s, i) => s + weight(i), 0);
    let r = rand() * total;
    for (const i of items) {
      r -= weight(i);
      if (r <= 0) return i;
    }
    return items[items.length - 1] as T;
  };
  const between = (lo: number, hi: number) => lo + rand() * (hi - lo);

  // ---- pricing rules, catalog and opening stock ----
  await services.settings.save(SETTINGS, clock.now());
  const categoryIds = new Map<string, string>();
  for (const name of new Set(CATALOG.map((p) => p.category))) {
    const category = createCategory(`cat_${name.toLowerCase()}`, name);
    await catalog.saveCategory(category);
    categoryIds.set(name, category.id);
  }
  const variants: Array<{ sku: string; weight: number; spec: ProductSpec }> = [];
  for (const spec of CATALOG) {
    const product = createProduct(`prod_${spec.code.toLowerCase()}`, spec.name, categoryIds.get(spec.category) as string);
    await catalog.saveProduct(product);
    for (const v of spec.variants) {
      const sku = `${spec.code}-${v.suffix}`;
      await catalog.saveVariant(
        createVariant(sku, product.id, money(spec.price, currency), clock.now(), { [v.attr]: v.value }, { weightGrams: spec.weight, taxCategory: spec.tax ?? "standard" }),
      );
      variants.push({ sku, weight: spec.popularity * (0.7 + rand() * 0.6), spec });
      const demand = spec.popularity * SALES_PER_POPULARITY * days; // about what this SKU sells over the whole period
      const recipe = SHORT_STOCK[sku];
      const opening = recipe ? Math.round(demand * recipe.open) + 4 : Math.round(demand * (1.3 + rand() * 0.7)) + 15;
      await inventory.receive(sku, opening, "seed-opening-stock");
    }
  }

  // ---- people ----
  const hash = await hashPassword(password);
  await users.create({ id: "usr_seed_staff", email: "staff@marketflow.test", role: "staff", passwordHash: hash, createdAt: start });
  const customers: Customer[] = [];
  for (let i = 0; i < customerCount; i++) {
    const joinDay = Math.floor((i / customerCount) * days * 0.85);
    const id = `usr_seed_c${String(i + 1).padStart(3, "0")}`;
    await users.create({ id, email: `customer${String(i + 1).padStart(3, "0")}@example.test`, role: "customer", passwordHash: hash, createdAt: new Date(start.getTime() + joinDay * DAY_MS + Math.floor(rand() * 20) * 3600_000) });
    customers.push({ id, joinDay });
  }

  // ---- the timeline ----
  const queue: Task[] = [];
  let seq = 0;
  const schedule = (at: Date, run: () => Promise<void>) => {
    if (at.getTime() <= now.getTime()) queue.push({ at, seq: ++seq, run });
  };
  const skipped: Record<string, number> = {};
  const guarded = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      if (!isBusinessError(e)) throw e;
      skipped[e.code] = (skipped[e.code] ?? 0) + 1;
    }
  };
  const paidBy = new Map<string, number>();

  async function placeOrder(customer: Customer, orderNo: number) {
    const id = `ord_seed_${String(orderNo).padStart(5, "0")}`;
    await orders.createCart(key("cart"), id, currency, customer.id);

    const wanted = weighted([1, 2, 3, 4], (n) => (n === 1 ? 45 : n === 2 ? 30 : n === 3 ? 15 : 10));
    const chosen = new Set<string>();
    while (chosen.size < wanted) chosen.add(weighted(variants, (v) => v.weight).sku);
    for (const sku of chosen) {
      clock.advance(Math.floor(between(20, 90)) * 1000);
      const variant = (await catalog.getVariant(sku)) as Variant;
      const price = priceAt(variant, clock.now());
      if (!price) continue;
      const qty = weighted([1, 2, 3], (q) => (q === 1 ? 70 : q === 2 ? 22 : 8));
      await orders.addItem(key("add"), id, sku, qty, price);
    }

    const fate = rand();
    if (fate < 0.07) return; // walked away with a full cart

    const firstTime = (paidBy.get(customer.id) ?? 0) === 0;
    const couponCodes = firstTime ? (rand() < 0.45 ? ["WELCOME10"] : []) : rand() < 0.12 ? ["SPRING5"] : [];
    clock.advance(Math.floor(between(60, 180)) * 1000);
    const cart = await orders.get(id);
    if (!cart) return;
    await checkoutOrder(services, currency, cart, key("checkout"), { region: "KE", shippingMethodId: "standard", couponCodes });

    if (fate < 0.14) {
      // Reserved the stock, never paid. Most of these get tidied up after a day.
      if (rand() < 0.8) schedule(new Date(clock.now().getTime() + DAY_MS), () => guarded(async () => void (await orders.cancel(key("auto-cancel"), id))));
      return;
    }

    clock.advance(Math.floor(between(60, 240)) * 1000);
    const declined = fate < 0.2;
    try {
      await orders.pay(key("pay"), id, declined ? "tok_decline" : "tok_approve");
    } catch (e) {
      if (!(e instanceof OrderError) || e.code !== "PAYMENT_DECLINED") throw e;
      clock.advance(120_000);
      if (rand() < 0.5) await orders.pay(key("pay"), id, "tok_approve"); // tried another card
      else {
        schedule(new Date(clock.now().getTime() + DAY_MS), () => guarded(async () => void (await orders.cancel(key("auto-cancel"), id))));
        return;
      }
    }
    paidBy.set(customer.id, (paidBy.get(customer.id) ?? 0) + 1);

    const paidAt = clock.now().getTime();
    const later = rand();
    if (later < 0.05) {
      schedule(new Date(paidAt + between(1, 6) * 3600_000), () => guarded(async () => void (await orders.cancel(key("cancel"), id))));
    } else if (later < 0.93) {
      schedule(new Date(paidAt + between(4, 50) * 3600_000), async () =>
        guarded(async () => {
          const shipped = await orders.fulfill(key("fulfil"), id);
          if (rand() < 0.07) {
            const line = pick(shipped.lines);
            schedule(new Date(clock.now().getTime() + between(3, 12) * DAY_MS), () =>
              guarded(async () => {
                const current = await orders.get(id);
                if (current) await processReturn(services, currency, current, key("return"), [{ sku: line.sku, qty: 1, condition: rand() < 0.2 ? "damaged" : "resellable" }]);
              }),
            );
          }
        }),
      );
    }
  }

  // Reordering: the short-stock fast sellers run out, staff order more, and it arrives a day later.
  let ordered = 0;
  let received = 0;
  const reorder = (sku: string, qty: number, dayIndex: number, arrives: boolean) => {
    const at = new Date(start.getTime() + dayIndex * DAY_MS + 9 * 3600_000);
    schedule(at, async () => {
      const po = await ops.createPurchaseOrder({ id: `po_seed_${sku}_${dayIndex}`, sku, qty, createdBy: "usr_seed_staff", at: clock.now() });
      ordered++;
      if (arrives) {
        schedule(new Date(at.getTime() + DAY_MS), async () => {
          await inventory.receiveOnce(po.sku, po.qty, `po:${po.id}`);
          await ops.markReceived(po.id, clock.now());
          received++;
        });
      }
    });
  };
  for (const [sku, recipe] of Object.entries(SHORT_STOCK)) {
    const demand = (variants.find((v) => v.sku === sku)?.spec.popularity ?? 5) * SALES_PER_POPULARITY * days;
    reorder(sku, Math.round(demand * recipe.reorder), Math.floor(days * 0.3), true);
    if (recipe.pending) reorder(sku, Math.round(demand * 0.6), Math.floor(days * 0.85), false);
  }

  // Two price rises part-way through, so price history is real.
  schedule(new Date(start.getTime() + Math.floor(days * 0.5) * DAY_MS + 8 * 3600_000), async () => {
    for (const sku of ["HOOD-GRY", "WALLET-TAN"]) {
      const v = (await catalog.getVariant(sku)) as Variant;
      await catalog.saveVariant(changePrice(v, money(Math.round((priceAt(v, clock.now())?.amount ?? 0) * 1.1 / 10) * 10, currency), clock.now()));
    }
  });

  // Orders: a weekly rhythm, a growing trend, and some noise.
  const weekday = [0.8, 1.0, 1.0, 1.05, 1.1, 1.25, 1.3];
  let orderNo = 0;
  for (let d = 0; d < days; d++) {
    const dayStart = start.getTime() + d * DAY_MS;
    const lambda = 8 * (weekday[new Date(dayStart).getUTCDay()] as number) * (1 + 0.5 * (d / days)) * between(0.8, 1.2);
    const active = customers.filter((c) => c.joinDay <= d);
    if (active.length === 0) continue;
    const times = Array.from({ length: Math.round(lambda) }, () => dayStart + (8 + rand() * 13.5) * 3600_000).sort((a, b) => a - b);
    for (const t of times) {
      const customer = active[Math.floor(Math.pow(rand(), 1.8) * active.length)] as Customer;
      const n = ++orderNo;
      schedule(new Date(t), () => guarded(() => placeOrder(customer, n)));
    }
  }

  // Run everything in time order. The clock only ever moves forward.
  while (queue.length > 0) {
    queue.sort((a, b) => a.at.getTime() - b.at.getTime() || a.seq - b.seq);
    const task = queue.shift() as Task;
    if (task.at.getTime() > clock.now().getTime()) clock.set(task.at);
    await task.run();
  }
  clock.set(now);

  const analytics = new SqliteAnalytics(db);
  const report = services.returns.reconcile(currency);
  return {
    days,
    customers: customerCount,
    products: CATALOG.length,
    skus: variants.length,
    ordersByState: await analytics.orderCountsByState(),
    netSales: await analytics.netSales({ from: start, to: new Date(now.getTime() + 1) }, currency),
    skippedFlows: skipped,
    purchaseOrders: { ordered: ordered - received, received },
    books: { balanced: report.balanced, problems: report.problems },
    logins: { staff: "staff@marketflow.test", customer: "customer001@example.test", password },
  };
}
