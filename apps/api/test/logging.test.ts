import { describe, expect, it } from "vitest";
import { openDatabase } from "@marketflow/storage";
import { buildApp, createServices, loadConfig } from "../src/index.js";

/** Runs a session of real requests with logging switched on and returns everything the server logged. */
async function logged(run: (call: (method: string, url: string, opts?: { token?: string; body?: unknown; key?: string }) => Promise<any>) => Promise<void>) {
  const lines: string[] = [];
  const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: "w".repeat(40), LOG_LEVEL: "info", RATE_LIMIT_MAX: "100000", AUTH_RATE_LIMIT_MAX: "1000" });
  const app = await buildApp({ config, services: createServices(openDatabase()), logStream: { write: (l: string) => void lines.push(l) } });
  await app.ready();
  const call = async (method: string, url: string, o: { token?: string; body?: unknown; key?: string } = {}) => {
    const res = await app.inject({ method: method as "GET", url, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.key ? { "idempotency-key": o.key } : {}) }, ...(o.body === undefined ? {} : { payload: o.body as object }) });
    try { return res.json(); } catch { return res.body; }
  };
  await run(call);
  await app.close();
  return lines.join("");
}

describe("what the server writes to its log", () => {
  it("never contains a password, a token, or a request body, whatever the request", async () => {
    const secrets = { regPassword: "Reg-Password-NeverLogMe-1", wrong: "Wrong-Password-NeverLogMe-2", adminMade: "Made-Password-NeverLogMe-3", note: "private-note-NeverLogMe-4" };
    let token = "";
    const text = await logged(async (call) => {
      await call("POST", "/auth/register", { body: { email: "shopper@example.com", password: secrets.regPassword } });
      token = (await call("POST", "/auth/login", { body: { email: "shopper@example.com", password: secrets.regPassword } })).token;
      await call("POST", "/auth/login", { body: { email: "shopper@example.com", password: secrets.wrong } }); // a failed sign-in
      await call("GET", "/orders", { token }); // carries the bearer token
      await call("POST", "/orders", { token, key: "cart-key-for-logging-1", body: { note: secrets.note } });
      await call("POST", "/admin/users", { token, body: { email: "x@example.com", password: secrets.adminMade, role: "staff" } }); // refused, but the body was sent
    });
    expect(text, "something was logged, so this test is not vacuous").toContain("incoming request");
    expect(text).toContain("/auth/login");
    for (const [what, secret] of Object.entries({ ...secrets, token })) expect(text, `the log must not contain ${what}`).not.toContain(secret);
    expect(text).not.toMatch(/scrypt|\$argon|passwordHash/i); // nor any stored password hash
  });

  it("logs the authorization header as redacted, so even a header dump would not leak a token", async () => {
    const text = await logged(async (call) => { await call("GET", "/orders", { token: "TOKEN-VALUE-THAT-MUST-NOT-APPEAR" }); });
    expect(text).not.toContain("TOKEN-VALUE-THAT-MUST-NOT-APPEAR");
  });
});
