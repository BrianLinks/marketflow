import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { ensureAdmin } from "../src/index.js";
import { signToken } from "../src/auth/tokens.js";
import { createTestApp, SECRET } from "./helpers.js";

const creds = { email: "Ada@Example.com", password: "correct-horse-battery" };

describe("registration and login", () => {
  it("registers a customer and never returns the password hash", async () => {
    const t = await createTestApp();
    const r = await t.req("POST", "/auth/register", { body: creds });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ email: "ada@example.com", role: "customer" });
    expect(JSON.stringify(r.body)).not.toMatch(/hash|scrypt/i);
  });

  it("cannot be used to grant yourself a role", async () => {
    const t = await createTestApp();
    const r = await t.req("POST", "/auth/register", { body: { ...creds, role: "admin" } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("treats emails as case-insensitive and refuses duplicates", async () => {
    const t = await createTestApp();
    await t.req("POST", "/auth/register", { body: creds });
    const again = await t.req("POST", "/auth/register", { body: { ...creds, email: "ADA@example.COM" } });
    expect(again).toMatchObject({ status: 409 });
    expect(again.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("rejects weak passwords and bad emails", async () => {
    const t = await createTestApp();
    expect((await t.req("POST", "/auth/register", { body: { ...creds, password: "short" } })).status).toBe(400);
    expect((await t.req("POST", "/auth/register", { body: { ...creds, email: "nope" } })).status).toBe(400);
  });

  it("logs in and the token works", async () => {
    const t = await createTestApp();
    await t.req("POST", "/auth/register", { body: creds });
    const login = await t.req("POST", "/auth/login", { body: creds });
    expect(login.status).toBe(200);
    const me = await t.req("GET", "/auth/me", { token: login.body.token });
    expect(me.body).toMatchObject({ email: "ada@example.com", role: "customer" });
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const t = await createTestApp();
    await t.req("POST", "/auth/register", { body: creds });
    const wrong = await t.req("POST", "/auth/login", { body: { ...creds, password: "wrong-password-here" } });
    const unknown = await t.req("POST", "/auth/login", { body: { email: "who@example.com", password: "wrong-password-here" } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it("rate-limits login attempts", async () => {
    const t = await createTestApp({ AUTH_RATE_LIMIT_MAX: "3" });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await t.req("POST", "/auth/login", { body: { email: "x@example.com", password: "nope-nope-nope" } })).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});

describe("tokens", () => {
  it("rejects missing, malformed and garbage credentials", async () => {
    const t = await createTestApp();
    expect((await t.req("GET", "/auth/me")).status).toBe(401);
    expect((await t.req("GET", "/auth/me", { headers: { authorization: "Basic abc" } })).status).toBe(401);
    expect((await t.req("GET", "/auth/me", { token: "not.a.jwt" })).status).toBe(401);
  });

  it("rejects a token signed with a different secret", async () => {
    const t = await createTestApp();
    const u = await t.user("customer");
    const forged = await signToken("z".repeat(40), u.id, 3600, t.clock.now().getTime());
    expect((await t.req("GET", "/auth/me", { token: forged })).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const t = await createTestApp();
    const u = await t.user("customer");
    const old = await signToken(SECRET, u.id, 60, t.clock.now().getTime() - 3_600_000);
    expect((await t.req("GET", "/auth/me", { token: old })).status).toBe(401);
  });

  it("rejects an unsigned (alg none) token", async () => {
    const t = await createTestApp();
    const u = await t.user("admin");
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: u.id, iss: "marketflow", aud: "marketflow-api", exp: 9999999999 })}.`;
    expect((await t.req("GET", "/auth/me", { token: unsigned })).status).toBe(401);
  });

  it("rejects a token meant for another service", async () => {
    const t = await createTestApp();
    const u = await t.user("customer");
    const other = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(u.id).setIssuer("someone-else").setAudience("marketflow-api").setExpirationTime("1h").sign(new TextEncoder().encode(SECRET));
    expect((await t.req("GET", "/auth/me", { token: other })).status).toBe(401);
  });

  it("accepts a token until it expires, then refuses it", async () => {
    const t = await createTestApp({ TOKEN_TTL_SECONDS: "60" });
    const u = await t.user("customer");
    const fresh = await signToken(SECRET, u.id, 60, t.clock.now().getTime());
    expect((await t.req("GET", "/auth/me", { token: fresh })).status).toBe(200);
    t.clock.advance(59_000);
    expect((await t.req("GET", "/auth/me", { token: fresh })).status).toBe(200);
    t.clock.advance(2_000);
    expect((await t.req("GET", "/auth/me", { token: fresh })).status).toBe(401);
  });

  it("rejects a valid token whose user no longer exists", async () => {
    const t = await createTestApp();
    const ghost = await signToken(SECRET, "usr_ghost", 3600, t.clock.now().getTime());
    expect((await t.req("GET", "/auth/me", { token: ghost })).status).toBe(401);
  });

  it("applies a demotion immediately, without waiting for the token to expire", async () => {
    const t = await createTestApp();
    const s = await t.user("staff");
    expect((await t.req("GET", "/inventory/NOPE-1", { token: s.token })).status).toBe(404); // allowed; the SKU just does not exist
    await t.services.users.setRole(s.id, "customer");
    expect((await t.req("GET", "/inventory/NOPE-1", { token: s.token })).status).toBe(403);
  });
});

describe("creating staff", () => {
  it("only an admin can create staff and admin accounts", async () => {
    const t = await createTestApp();
    const admin = await t.user("admin");
    const staff = await t.user("staff");
    const customer = await t.user("customer");
    const body = { email: "new@example.com", password: "another-long-password", role: "staff" };
    expect((await t.req("POST", "/admin/users", { body })).status).toBe(401);
    expect((await t.req("POST", "/admin/users", { token: customer.token, body })).status).toBe(403);
    expect((await t.req("POST", "/admin/users", { token: staff.token, body })).status).toBe(403);
    const ok = await t.req("POST", "/admin/users", { token: admin.token, body });
    expect(ok).toMatchObject({ status: 201 });
    expect(ok.body.role).toBe("staff");
  });

  it("bootstraps the first admin from the environment, once", async () => {
    const t = await createTestApp({ ADMIN_EMAIL: "root@example.com", ADMIN_PASSWORD: "a-long-enough-password" });
    const config = { adminEmail: "root@example.com", adminPassword: "a-long-enough-password" } as Parameters<typeof ensureAdmin>[1];
    expect(await ensureAdmin(t.services, config)).toBe(true);
    expect(await ensureAdmin(t.services, config)).toBe(false);
    const login = await t.req("POST", "/auth/login", { body: { email: "root@example.com", password: "a-long-enough-password" } });
    expect(login.body.user.role).toBe("admin");
  });
});
