import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { verifyToken } from "./auth/tokens.js";
import type { AppConfig } from "./config.js";
import { HttpError, mapError } from "./errors.js";
import { registerAudit } from "./audit.js";
import type { Access } from "./http.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerWeb } from "./web.js";
import { registerCatalogRoutes } from "./routes/catalog.js";
import { registerCustomerRoutes } from "./routes/customers.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerInventoryRoutes } from "./routes/inventory.js";
import { registerOrderRoutes } from "./routes/orders.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerPricingRoutes } from "./routes/pricing.js";
import { registerPromotionRoutes } from "./routes/promotions.js";
import { registerPurchasingRoutes } from "./routes/purchasing.js";
import { registerReturnRoutes } from "./routes/returns.js";
import type { Services } from "./services.js";

export interface RouteInfo {
  readonly method: string;
  readonly url: string;
  readonly access: Access | undefined;
  /** Declared audit action, if the route records its changes in the audit trail. */
  readonly audit: string | undefined;
  /** The stated reason a state-changing route is not audited. */
  readonly noAudit: string | undefined;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Every registered route and its declared access policy. Used by tests to audit coverage. */
    routeTable: RouteInfo[];
  }
}

export interface BuildOptions {
  readonly config: AppConfig;
  readonly services: Services;
  /** Lets tests add routes before the app starts. */
  readonly extend?: (app: FastifyInstance) => void;
  /** A folder holding a built single-page app to serve at the site root. */
  readonly webRoot?: string;
  /** Where request logs go. Tests use this to read them back; normally logs go to the console. */
  readonly logStream?: { write(line: string): unknown };
}

export interface Ctx {
  readonly config: AppConfig;
  readonly services: Services;
}

export async function buildApp({ config, services, extend, webRoot, logStream }: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.logLevel === "silent" ? false : { level: config.logLevel, redact: ["req.headers.authorization"], ...(logStream ? { stream: logStream } : {}) },
    bodyLimit: 100 * 1024,
  });

  const routes: RouteInfo[] = [];
  app.decorate("routeTable", routes);
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      routes.push({ method, url: route.url, access: route.config?.access, audit: route.config?.audit?.action, noAudit: route.config?.noAudit });
    }
  });

  await app.register(rateLimit, { max: config.rateLimitMax, timeWindow: "1 minute" });
  app.decorateRequest("user", null);
  registerAudit(app, services);

  app.addHook("onSend", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store"); // API answers are never cached
  });

  // The single gate. A route with no declared policy is refused, never left open.
  app.addHook("onRequest", async (request) => {
    if (request.is404) return;
    const access = request.routeOptions.config.access;
    if (access === undefined) {
      request.log.error({ url: request.url }, "route has no access policy; refusing the request");
      throw new HttpError(500, "INTERNAL_ERROR", "something went wrong on our side");
    }
    if (access === "public") return;

    const header = request.headers.authorization;
    const token = typeof header === "string" ? /^Bearer\s+(\S+)$/i.exec(header)?.[1] : undefined;
    if (!token) throw new HttpError(401, "UNAUTHENTICATED", "missing or malformed Authorization header");
    let userId: string;
    try {
      userId = await verifyToken(config.jwtSecret, token, services.clock());
    } catch {
      throw new HttpError(401, "UNAUTHENTICATED", "invalid or expired token");
    }
    // The role comes from the database every time, so a demotion applies immediately.
    const user = await services.users.findById(userId);
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "invalid or expired token");
    request.user = { id: user.id, email: user.email, role: user.role };
    if (typeof access !== "string" && !access.includes(user.role)) {
      throw new HttpError(403, "FORBIDDEN", "you do not have permission to do that");
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const mapped = mapError(error);
    if (mapped.status >= 500) request.log.error(error);
    return reply.code(mapped.status).send({
      error: { code: mapped.code, message: mapped.message, ...(mapped.details === undefined ? {} : { details: mapped.details }) },
    });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: "NOT_FOUND", message: "route not found" } }),
  );

  const ctx: Ctx = { config, services };
  app.get("/health", { config: { access: "public" } }, async () => ({ status: "ok" }));
  registerAuthRoutes(app, ctx);
  registerCatalogRoutes(app, ctx);
  registerInventoryRoutes(app, ctx);
  registerPricingRoutes(app, ctx);
  registerOrderRoutes(app, ctx);
  registerReturnRoutes(app, ctx);
  registerDashboardRoutes(app, ctx);
  registerPurchasingRoutes(app, ctx);
  registerCustomerRoutes(app, ctx);
  registerPromotionRoutes(app, ctx);
  registerAuditRoutes(app, ctx);
  registerNotificationRoutes(app, ctx);
  if (webRoot) registerWeb(app, webRoot);
  extend?.(app);
  return app;
}
