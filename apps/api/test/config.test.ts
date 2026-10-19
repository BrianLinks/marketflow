import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_JWT_SECRET, loadConfig } from "../src/index.js";

const prod = { NODE_ENV: "production", JWT_SECRET: "p".repeat(40), DATABASE_PATH: "/var/data/mf.db" };

describe("configuration", () => {
  it("has safe development defaults", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ env: "development", port: 3000, host: "127.0.0.1", storeCurrency: "USD", jwtSecret: DEFAULT_JWT_SECRET });
  });

  it("treats empty variables as unset", () => {
    expect(loadConfig({ PORT: "", ADMIN_EMAIL: "" }).port).toBe(3000);
  });

  it("refuses to start in production with the default secret", () => {
    expect(() => loadConfig({ ...prod, JWT_SECRET: DEFAULT_JWT_SECRET })).toThrow(/default development secret/);
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_PATH: "/x.db" })).toThrow(ConfigError); // secret not set at all
  });

  it("refuses a short secret or an in-memory database in production", () => {
    expect(() => loadConfig({ ...prod, JWT_SECRET: "short" })).toThrow(/at least 32/);
    expect(() => loadConfig({ ...prod, DATABASE_PATH: ":memory:" })).toThrow(/in-memory/);
  });

  it("reports every problem at once", () => {
    try {
      loadConfig({ NODE_ENV: "production", JWT_SECRET: "short", DATABASE_PATH: ":memory:" });
      expect.unreachable();
    } catch (e) {
      expect((e as ConfigError).problems).toHaveLength(2);
    }
  });

  it("accepts a proper production configuration", () => {
    expect(loadConfig({ ...prod, ADMIN_EMAIL: "boss@example.com", ADMIN_PASSWORD: "a-long-enough-password" })).toMatchObject({ env: "production" });
  });

  it("rejects malformed values", () => {
    expect(() => loadConfig({ PORT: "99999" })).toThrow(/PORT/);
    expect(() => loadConfig({ STORE_CURRENCY: "dollars" })).toThrow(/STORE_CURRENCY/);
    expect(() => loadConfig({ ADMIN_EMAIL: "not-an-email" })).toThrow(/ADMIN_EMAIL/);
    expect(() => loadConfig({ ADMIN_PASSWORD: "short" })).toThrow(/ADMIN_PASSWORD/);
  });
});
