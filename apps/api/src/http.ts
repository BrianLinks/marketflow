import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import type { Role } from "@marketflow/storage";
import { HttpError } from "./errors.js";

export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
}

/** Who may call a route. Every route must declare one; routes that do not are refused. */
export type Access = "public" | "authenticated" | readonly Role[];

declare module "fastify" {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export function currentUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, "UNAUTHENTICATED", "sign in first");
  return req.user;
}

/** Validates input and rejects anything unexpected, with a message that names each problem. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      "VALIDATION_FAILED",
      "the request is not valid",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}

const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

/**
 * Reads the Idempotency-Key header and scopes it to the signed-in user, so two people
 * who happen to pick the same key can never see or block each other's requests.
 */
export function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers["idempotency-key"];
  if (typeof raw !== "string" || !KEY.test(raw)) {
    throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "send a unique Idempotency-Key header (8-128 characters: letters, digits, _ . : -)");
  }
  return `${currentUser(req).id}:${raw}`;
}

export const money = (m: { amount: number; currency: string }) => ({ amount: m.amount, currency: m.currency });
