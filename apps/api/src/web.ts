import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

// Scripts and styles may only come from this site; nothing can embed the dashboard in another page.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

/**
 * Serves a built single-page app. Every file found under `root` at startup gets its own route, so a
 * request can only ever reach a file that was listed; there is no path to traverse. Returns how many files are served.
 */
export function registerWeb(app: FastifyInstance, root: string): number {
  if (!existsSync(join(root, "index.html"))) return 0;
  let count = 0;
  for (const file of walk(root)) {
    const type = TYPES[extname(file).toLowerCase()];
    if (!type) continue;
    const url = `/${relative(root, file).split(sep).join("/")}`;
    const body = readFileSync(file);
    const isHtml = type.startsWith("text/html");
    const handler = (_req: unknown, reply: FastifyReply) => {
      reply.header("content-type", type);
      // Hashed assets never change, so they can be cached for good; the page itself must always be rechecked.
      reply.header("cache-control", url.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
      if (isHtml) {
        reply.header("content-security-policy", CSP);
        reply.header("referrer-policy", "no-referrer");
      }
      return reply.send(body);
    };
    app.get(url, { config: { access: "public" } }, handler);
    if (url === "/index.html") app.get("/", { config: { access: "public" } }, handler);
    count++;
  }
  return count;
}
