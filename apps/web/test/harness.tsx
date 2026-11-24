import type { FastifyInstance } from "fastify";
import { buildApp, createServices, hashPassword, loadConfig, seedDemoData, type Services } from "@marketflow/api";
import { openDatabase } from "@marketflow/storage";

export const NOW = new Date("2026-06-17T12:00:00Z");

export class Clock {
  ms = NOW.getTime();
  now = () => new Date(this.ms);
  advance(ms: number) {
    this.ms += ms;
  }
}

type FetchFn = typeof globalThis.fetch;

/** Routes the browser's fetch straight into the server, as if over the network. */
function bridge(app: FastifyInstance, onRequest: (method: string, url: string) => void): FetchFn {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init.method ?? "GET").toUpperCase();
    onRequest(method, url);
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    const res = await app.inject({ method: method as "GET", url, headers, ...(init.body ? { payload: init.body as string } : {}) });
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) out[k] = Array.isArray(v) ? v.join(", ") : String(v);
    return new Response(new Uint8Array(res.rawPayload), { status: res.statusCode, headers: out });
  }) as FetchFn;
}

export interface Shop {
  app: FastifyInstance;
  services: Services;
  clock: Clock;
  /** Every request the page made, as "METHOD /path". */
  requests: string[];
  /** Make the next requests fail like a dropped connection, until `works()` is called. */
  breakNetwork(match?: (url: string) => boolean): void;
  works(): void;
  /** The next `times` matching requests reach the server and are carried out, but the reply never arrives. */
  loseReply(match: (method: string, url: string) => boolean, times?: number): void;
  /** A direct call to the server, outside the page, to check what really happened. */
  call(method: string, path: string, opts?: { token?: string; body?: unknown; key?: string }): Promise<{ status: number; body: any }>;
  token(email?: string, password?: string): Promise<string>;
  close(): Promise<void>;
}

export const STAFF = { email: "staff@marketflow.test", password: "demo-password-1234" };
export const CUSTOMER = { email: "customer001@example.test", password: "demo-password-1234" };
export const ADMIN = { email: "admin@marketflow.test", password: "admin-password-1234" };

/** A seeded shop plus the page's fetch wired to it. The seed plays real orders through the real rules. */
export async function startShop(opts: { days?: number; customers?: number; seed?: number } = {}): Promise<Shop> {
  const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: "w".repeat(40), LOG_LEVEL: "silent", RATE_LIMIT_MAX: "100000", AUTH_RATE_LIMIT_MAX: "1000" });
  const db = openDatabase();
  await seedDemoData(db, { now: NOW, days: opts.days ?? 30, customers: opts.customers ?? 40, seed: opts.seed ?? 5 });
  const clock = new Clock();
  const services = createServices(db, clock.now);
  await services.users.create({ id: "usr_test_admin", email: ADMIN.email, role: "admin", passwordHash: await hashPassword(ADMIN.password), createdAt: NOW });
  const app = await buildApp({ config, services });
  await app.ready();

  const requests: string[] = [];
  const real = globalThis.fetch;
  const wired = bridge(app, (m, u) => requests.push(`${m} ${u}`));
  let broken: ((url: string) => boolean) | null = null;
  let lose: { match: (method: string, url: string) => boolean; left: number } | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (broken?.(url)) throw new TypeError("Failed to fetch");
    const reply = await wired(input, init);
    if (lose && lose.left > 0 && lose.match((init?.method ?? "GET").toUpperCase(), url)) {
      lose.left--;
      throw new TypeError("Failed to fetch"); // the work was done; only the answer was lost
    }
    return reply;
  }) as FetchFn;

  const call: Shop["call"] = async (method, path, o = {}) => {
    const res = await app.inject({
      method: method as "GET", url: path,
      headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.key ? { "idempotency-key": o.key } : {}) },
      ...(o.body === undefined ? {} : { payload: o.body as object }),
    });
    let body: unknown = res.body;
    try { body = res.json(); } catch { /* not JSON */ }
    return { status: res.statusCode, body };
  };
  return {
    app, services, clock, requests, call,
    breakNetwork: (match = () => true) => { broken = match; },
    works: () => { broken = null; },
    loseReply: (match, times = 1) => { lose = { match, left: times }; },
    token: async (email = STAFF.email, password = STAFF.password) => (await call("POST", "/auth/login", { body: { email, password } })).body.token as string,
    close: async () => { globalThis.fetch = real; await app.close(); },
  };
}
