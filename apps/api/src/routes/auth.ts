import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { StorageError } from "@marketflow/storage";
import { burnPasswordCheck, hashPassword, verifyPassword } from "../auth/passwords.js";
import { signToken } from "../auth/tokens.js";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { currentUser, parse } from "../http.js";

const email = z.email().max(254);
const newPassword = z.string().min(12, "use at least 12 characters").max(128);
const registerBody = z.strictObject({ email, password: newPassword });
const loginBody = z.strictObject({ email, password: z.string().min(1).max(128) });
const adminBody = z.strictObject({ email, password: newPassword, role: z.enum(["admin", "staff", "customer"]) });

export function registerAuthRoutes(app: FastifyInstance, { config, services }: Ctx): void {
  const { users, clock } = services;
  const limited = { max: config.authRateLimitMax, timeWindow: "1 minute" };

  async function createUser(address: string, password: string, role: "admin" | "staff" | "customer") {
    const user = { id: `usr_${crypto.randomUUID()}`, email: address.trim().toLowerCase(), role, passwordHash: await hashPassword(password), createdAt: clock() };
    try {
      await users.create(user);
    } catch (error) {
      if (error instanceof StorageError && error.code === "DUPLICATE") {
        throw new HttpError(409, "EMAIL_TAKEN", "that email is already registered");
      }
      throw error;
    }
    return { id: user.id, email: user.email, role: user.role };
  }

  // Public sign-up always creates a customer. Staff and admins are created by an admin.
  app.post("/auth/register", { config: { access: "public", rateLimit: limited, noAudit: "people registering themselves" } }, async (req, reply) => {
    const body = parse(registerBody, req.body);
    return reply.code(201).send(await createUser(body.email, body.password, "customer"));
  });

  app.post("/auth/login", { config: { access: "public", rateLimit: limited, noAudit: "people signing in; failed attempts are throttled instead" } }, async (req) => {
    const body = parse(loginBody, req.body);
    const user = await users.findByEmail(body.email.trim().toLowerCase());
    // The same answer, and similar timing, whether the email exists or the password is wrong.
    if (!user) {
      await burnPasswordCheck(body.password);
      throw new HttpError(401, "INVALID_CREDENTIALS", "email or password is incorrect");
    }
    if (!(await verifyPassword(body.password, user.passwordHash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "email or password is incorrect");
    }
    return {
      token: await signToken(config.jwtSecret, user.id, config.tokenTtlSeconds, clock().getTime()),
      tokenType: "Bearer",
      expiresIn: config.tokenTtlSeconds,
      user: { id: user.id, email: user.email, role: user.role },
    };
  });

  app.get("/auth/me", { config: { access: "authenticated" } }, async (req) => currentUser(req));

  app.post("/admin/users", { config: { access: ["admin"], audit: { action: "user.create", subjectType: "user", statuses: [201], subjectId: (_r, p) => p.id, summary: (_r, p) => `Created ${p.role} account ${p.email}`, details: (_r, p) => ({ role: p.role }) } } }, async (req, reply) => {
    const body = parse(adminBody, req.body);
    return reply.code(201).send(await createUser(body.email, body.password, body.role));
  });
}
