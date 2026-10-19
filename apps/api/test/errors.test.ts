import { describe, expect, it } from "vitest";
import { OrderError } from "@marketflow/orders";
import { InventoryError } from "@marketflow/inventory";
import { HttpError, mapError } from "../src/errors.js";
import { PaymentTimeoutError } from "../src/payments.js";
import { createTestApp } from "./helpers.js";

describe("error mapping", () => {
  it("maps known domain errors to sensible statuses", () => {
    expect(mapError(new OrderError("INVALID_TRANSITION", "x")).status).toBe(409);
    expect(mapError(new OrderError("PAYMENT_DECLINED", "x")).status).toBe(402);
    expect(mapError(new OrderError("NOT_FOUND", "x")).status).toBe(404);
    expect(mapError(new InventoryError("INSUFFICIENT_STOCK", "x")).status).toBe(409);
    expect(mapError(new PaymentTimeoutError()).status).toBe(504);
    expect(mapError(new HttpError(418, "TEAPOT", "short and stout"))).toMatchObject({ status: 418, code: "TEAPOT" });
  });

  it("never leaks the message of an unexpected error", () => {
    const m = mapError(new Error("password=hunter2 at /srv/app/db.ts:44"));
    expect(m).toEqual({ status: 500, code: "INTERNAL_ERROR", message: "something went wrong on our side" });
  });
});

describe("http behaviour", () => {
  it("hides internals when a handler crashes", async () => {
    const t = await createTestApp({}, (app) => {
      app.get("/boom", { config: { access: "public" } }, async () => {
        throw new Error("password=hunter2");
      });
    });
    const r = await t.req("GET", "/boom");
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("hunter2");
  });

  it("answers unknown routes with JSON, not a stack trace", async () => {
    const t = await createTestApp();
    const r = await t.req("GET", "/nope");
    expect(r).toMatchObject({ status: 404 });
    expect(r.body.error.code).toBe("NOT_FOUND");
  });

  it("rejects malformed JSON and oversized bodies", async () => {
    const t = await createTestApp();
    const bad = await t.app.inject({ method: "POST", url: "/auth/login", headers: { "content-type": "application/json" }, payload: "{not json" });
    expect(bad.statusCode).toBe(400);
    const big = await t.app.inject({ method: "POST", url: "/auth/login", headers: { "content-type": "application/json" }, payload: JSON.stringify({ email: "a@b.co", password: "x".repeat(200_000) }) });
    expect(big.statusCode).toBe(413);
  });

  it("sends safe headers on every response", async () => {
    const t = await createTestApp();
    for (const url of ["/health", "/nope"]) {
      const r = await t.req("GET", url);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["cache-control"]).toBe("no-store");
    }
  });
});
