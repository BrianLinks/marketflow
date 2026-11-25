import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Role } from "@marketflow/storage";
import type { Services } from "./services.js";

type Payload = Record<string, any>; // the JSON answer the route is sending

/** What a route declares so that a successful change is written to the audit trail. */
export interface AuditSpec {
  /** Dotted, like "price.change". Unique across routes. */
  readonly action: string;
  readonly subjectType: string;
  readonly subjectId: (req: FastifyRequest, payload: Payload) => string;
  readonly summary: (req: FastifyRequest, payload: Payload) => string;
  readonly details?: (req: FastifyRequest, payload: Payload) => Record<string, unknown> | undefined;
  /** Answers that mean "the change happened". Default 200 and 201. */
  readonly statuses?: readonly number[];
  /** Whose actions are recorded. Default staff and admin; a shopper's own actions are not business changes. */
  readonly actors?: readonly Role[];
}

/** A handler can refine what is recorded: skip it (nothing changed), reword it, or add details such as the old value. */
export interface AuditNote {
  skip?: boolean;
  summary?: string;
  details?: Record<string, unknown>;
}

declare module "fastify" {
  interface FastifyContextConfig {
    audit?: AuditSpec;
    /** Why a state-changing route is deliberately not audited. Every such route must say one or the other. */
    noAudit?: string;
  }
  interface FastifyRequest {
    audit: AuditNote;
  }
}

const DEFAULT_ACTORS: readonly Role[] = ["staff", "admin"];

export const minor = (amount: number, currency = "USD"): string => `${(amount / 100).toFixed(2)} ${currency}`;

/**
 * Records every declared change after it succeeded. A failed request records nothing, a repeated request (same
 * idempotency key) records once, and a problem writing the entry is logged but never turns a completed change into an error.
 */
export function registerAudit(app: FastifyInstance, services: Services): void {
  app.decorateRequest("audit", null as unknown as AuditNote);
  app.addHook("onRequest", async (request) => {
    request.audit = {};
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const spec = request.routeOptions?.config?.audit;
    if (!spec || request.is404) return payload;
    if (!(spec.statuses ?? [200, 201]).includes(reply.statusCode)) return payload;
    const actor = request.user;
    if (!actor || !(spec.actors ?? DEFAULT_ACTORS).includes(actor.role) || request.audit?.skip) return payload;
    try {
      let body: Payload = {};
      if (typeof payload === "string") {
        try { body = JSON.parse(payload) as Payload; } catch { /* not JSON: nothing to read from it */ }
      }
      const key = request.headers["idempotency-key"];
      const details = { ...(spec.details?.(request, body) ?? {}), ...(request.audit.details ?? {}) };
      await services.audit.record({
        at: services.clock(),
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: spec.action,
        subjectType: spec.subjectType,
        subjectId: String(spec.subjectId(request, body)),
        summary: request.audit.summary ?? spec.summary(request, body),
        ...(Object.keys(details).length ? { details } : {}),
        requestId: request.id,
        ...(typeof key === "string" ? { requestKey: key } : {}),
      });
    } catch (error) {
      request.log.error({ err: error, action: spec.action }, "could not record an audit entry");
    }
    return payload;
  });
}
