import { describe, expect, it } from "vitest";
import type { Access } from "../src/http.js";
import { createTestApp } from "./helpers.js";

const ROLES = ["anonymous", "customer", "staff", "admin"] as const;
const allowed = (access: Access, role: (typeof ROLES)[number]): boolean =>
  access === "public" ? true : role === "anonymous" ? false : access === "authenticated" ? true : access.includes(role);

describe("access policy", () => {
  it("every route declares who may call it", async () => {
    const t = await createTestApp();
    const missing = t.app.routeTable.filter((r) => r.access === undefined).map((r) => `${r.method} ${r.url}`);
    expect(missing).toEqual([]);
    expect(t.app.routeTable.length).toBeGreaterThan(20);
  });

  it("refuses a route that forgot to declare a policy", async () => {
    const t = await createTestApp({}, (app) => {
      app.get("/forgot", async () => ({ secret: "visible" }));
    });
    expect(t.app.routeTable.find((r) => r.url === "/forgot")?.access).toBeUndefined();
    const anon = await t.req("GET", "/forgot");
    const admin = await t.req("GET", "/forgot", { token: (await t.user("admin")).token });
    for (const r of [anon, admin]) {
      expect(r.status).toBe(500);
      expect(JSON.stringify(r.body)).not.toContain("visible");
    }
  });

  it("enforces each route's policy for every kind of caller", async () => {
    const t = await createTestApp({ RATE_LIMIT_MAX: "10000", AUTH_RATE_LIMIT_MAX: "10000" });
    const tokens = {
      anonymous: undefined,
      customer: (await t.user("customer")).token,
      staff: (await t.user("staff")).token,
      admin: (await t.user("admin")).token,
    };
    let checked = 0;
    for (const route of t.app.routeTable) {
      const url = route.url.replace(":id", "ord_probe").replace(":sku", "PROBE-1");
      for (const role of ROLES) {
        const res = await t.req(route.method, url, { token: tokens[role], key: "probe-key-0001", body: ["POST", "PATCH", "PUT"].includes(route.method) ? {} : undefined });
        const label = `${role} ${route.method} ${route.url} -> ${res.status}`;
        if (allowed(route.access as Access, role)) {
          expect([401, 403], label).not.toContain(res.status);
        } else {
          expect(res.status, label).toBe(role === "anonymous" ? 401 : 403);
        }
        checked++;
      }
    }
    expect(checked).toBe(t.app.routeTable.length * 4);
  });

  it("states the rules that matter most, explicitly", async () => {
    const t = await createTestApp();
    const byRoute = (m: string, u: string) => t.app.routeTable.find((r) => r.method === m && r.url === u)?.access;
    expect(byRoute("GET", "/orders/:id")).not.toBe("public"); // the classic hole
    expect(byRoute("GET", "/orders/:id")).toEqual(["customer", "staff", "admin"]);
    expect(byRoute("POST", "/orders/:id/fulfill")).toEqual(["staff", "admin"]);
    expect(byRoute("POST", "/products")).toEqual(["staff", "admin"]);
    expect(byRoute("POST", "/admin/users")).toEqual(["admin"]);
    expect(byRoute("GET", "/products")).toBe("public");
  });
});
