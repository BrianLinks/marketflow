import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase } from "@marketflow/storage";
import { buildApp, createServices, loadConfig } from "../src/index.js";

let outer: string;
let root: string;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  outer = mkdtempSync(join(tmpdir(), "mf-web-"));
  root = join(outer, "dist");
  mkdirSync(join(root, "assets", "sub"), { recursive: true });
  writeFileSync(join(outer, "secret-outside.txt"), "TOP SECRET OUTSIDE THE FOLDER");
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Shop</title>");
  writeFileSync(join(root, "assets", "app-abc123.js"), "console.log('hi')");
  writeFileSync(join(root, "assets", "app-abc123.css"), "body{margin:0}");
  writeFileSync(join(root, "assets", "sub", "deep.js"), "export {}");
  writeFileSync(join(root, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(join(root, ".hidden"), "dotfile");
  writeFileSync(join(root, ".secrets.json"), '{"key":"TOP SECRET DOTFILE"}'); // a normal extension, so only the dotfile rule stops it
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config.txt"), "TOP SECRET GIT");
  writeFileSync(join(root, "tool.exe"), "binary");
  const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: "w".repeat(40), LOG_LEVEL: "silent" });
  app = await buildApp({ config, services: createServices(openDatabase()), webRoot: root });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  rmSync(outer, { recursive: true, force: true });
});

const get = (url: string) => app.inject({ method: "GET", url });

describe("serving the dashboard", () => {
  it("serves the page at / and /index.html with strict security headers", async () => {
    for (const url of ["/", "/index.html"]) {
      const r = await get(url);
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(r.body).toContain("<title>Shop</title>");
      expect(r.headers["cache-control"]).toBe("no-cache"); // the page itself is always rechecked
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      const csp = String(r.headers["content-security-policy"]);
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|\*/);
    }
  });

  it("serves built assets with the right type, cached for good", async () => {
    const js = await get("/assets/app-abc123.js");
    expect(js).toMatchObject({ statusCode: 200, body: "console.log('hi')" });
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(js.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((await get("/assets/app-abc123.css")).headers["content-type"]).toBe("text/css; charset=utf-8");
    expect((await get("/assets/sub/deep.js")).statusCode).toBe(200);
    expect((await get("/favicon.svg")).headers["content-type"]).toBe("image/svg+xml");
  });

  it("only serves files that were listed at startup: no dotfiles, no unknown types, no directories", async () => {
    for (const url of ["/.hidden", "/.secrets.json", "/.git/config.txt", "/tool.exe", "/assets/", "/assets", "/assets/sub", "/nope.js", "/assets/missing.js"]) {
      const r = await get(url);
      expect(r.statusCode, url).toBe(404);
      expect(r.json().error.code).toBe("NOT_FOUND");
    }
  });

  it("path tricks cannot reach anything outside the folder", async () => {
    for (const url of [
      "/../secret-outside.txt", "/assets/../../secret-outside.txt", "/%2e%2e/secret-outside.txt", "/assets/%2e%2e/%2e%2e/secret-outside.txt",
      "/..%2fsecret-outside.txt", "/%2e%2e%2fsecret-outside.txt", "/assets/..%5c..%5csecret-outside.txt", "//etc/passwd", "/secret-outside.txt", "/index.html/../../secret-outside.txt",
    ]) {
      const r = await get(url);
      expect(r.body, url).not.toContain("TOP SECRET");
      expect(r.body, url).not.toContain("root:");
    }
  });

  it("only answers GET and HEAD for the page", async () => {
    expect((await app.inject({ method: "POST", url: "/", payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: "/index.html", payload: {} })).statusCode).toBe(404);
    const head = await app.inject({ method: "HEAD", url: "/" });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
  });

  it("the API keeps working beside it, and stays protected and uncached", async () => {
    expect((await get("/health")).json()).toEqual({ status: "ok" });
    const orders = await get("/orders");
    expect(orders.statusCode).toBe(401);
    expect(orders.headers["cache-control"]).toBe("no-store");
    expect((await get("/admin/analytics/kpis")).statusCode).toBe(401);
  });

  it("every file route is declared public, so the 'no route without a policy' audit still passes", () => {
    const missing = app.routeTable.filter((r) => r.access === undefined);
    expect(missing).toEqual([]);
    const pages = app.routeTable.filter((r) => ["/", "/index.html", "/favicon.svg", "/assets/app-abc123.js"].includes(r.url));
    expect(pages.length).toBe(4);
    expect(pages.every((r) => r.access === "public")).toBe(true);
  });
});

describe("without a built dashboard", () => {
  it("the API simply has no page at /, and says so cleanly", async () => {
    const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: "w".repeat(40), LOG_LEVEL: "silent" });
    const bare = await buildApp({ config, services: createServices(openDatabase()), webRoot: join(outer, "does-not-exist") });
    await bare.ready();
    const r = await bare.inject({ method: "GET", url: "/" });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("NOT_FOUND");
    await bare.close();
  });
});
