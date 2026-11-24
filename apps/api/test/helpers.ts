import type { FastifyInstance } from "fastify";
import { openDatabase } from "@marketflow/storage";
import type { Role } from "@marketflow/storage";
import { buildApp, type BuildOptions, createServices, loadConfig, type Services } from "../src/index.js";
import { seedDemoData, type SeedOptions } from "../src/seed.js";
import { signToken } from "../src/auth/tokens.js";
import { hashPassword } from "../src/auth/passwords.js";

export const SECRET = "t".repeat(40);

export class TestClock {
  private ms: number;
  constructor(ms?: number) {
    this.ms = ms ?? Date.parse("2026-06-01T12:00:00Z");
  }
  now = () => new Date(this.ms);
  advance(ms: number) {
    this.ms += ms;
  }
}

export interface Reply {
  status: number;
  body: any;
  headers: Record<string, unknown>;
}

export interface TestApp {
  app: FastifyInstance;
  services: Services;
  clock: TestClock;
  req(method: string, url: string, opts?: { token?: string | undefined; body?: unknown; key?: string; headers?: Record<string, string> }): Promise<Reply>;
  user(role: Role, name?: string): Promise<{ id: string; email: string; token: string }>;
}

let counter = 0;
export const key = (label = "k") => `${label}-${String(++counter).padStart(6, "0")}`;

export async function createTestApp(
  env: Record<string, string> = {},
  extend?: BuildOptions["extend"],
  opts: { now?: Date; seed?: SeedOptions } = {},
): Promise<TestApp> {
  const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: SECRET, LOG_LEVEL: "silent", ...env });
  const clock = new TestClock(opts.now?.getTime());
  const db = openDatabase();
  // Optionally fill the shop with a story first (played through the real services), then serve it.
  if (opts.seed) await seedDemoData(db, { now: clock.now(), ...opts.seed });
  const services = createServices(db, clock.now);
  const app = await buildApp({ config, services, ...(extend ? { extend } : {}) });
  await app.ready();

  return {
    app,
    services,
    clock,
    async req(method, url, opts = {}) {
      const res = await app.inject({
        method: method as "GET",
        url,
        headers: {
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.key ? { "idempotency-key": opts.key } : {}),
          ...(opts.headers ?? {}),
        },
        ...(opts.body === undefined ? {} : { payload: opts.body as object }),
      });
      let body: unknown = res.body;
      try {
        body = res.json();
      } catch {
        // not JSON
      }
      return { status: res.statusCode, body, headers: res.headers };
    },
    // Users are created directly and given a signed token, which keeps tests fast.
    async user(role, name = role) {
      const id = `usr_${name}_${++counter}`;
      const email = `${name}${counter}@example.com`;
      await services.users.create({ id, email, role, passwordHash: await cheapHash(), createdAt: clock.now() });
      return { id, email, token: await signToken(SECRET, id, 3600, clock.now().getTime()) };
    },
  };
}

let cached: Promise<string> | undefined;
const cheapHash = () => (cached ??= hashPassword("correct-horse-battery"));

/** Staff creates one product with two SKUs and stocks them. Returns the SKUs. */
export async function seedCatalog(t: TestApp, staffToken: string, stock = 10) {
  const cat = await t.req("POST", "/categories", { token: staffToken, body: { name: "Shirts" } });
  const prod = await t.req("POST", "/products", {
    token: staffToken,
    body: {
      name: "Tee",
      categoryId: cat.body.id,
      variants: [
        { sku: "TEE-RED", priceMinor: 1000, weightGrams: 200, attributes: { colour: "red" } },
        { sku: "TEE-BLUE", priceMinor: 2500, weightGrams: 300, taxCategory: "reduced" },
      ],
    },
  });
  for (const sku of ["TEE-RED", "TEE-BLUE"]) {
    await t.req("POST", `/inventory/${sku}/receive`, { token: staffToken, body: { qty: stock, ref: "po-1" } });
  }
  return { categoryId: cat.body.id as string, productId: prod.body.id as string };
}
