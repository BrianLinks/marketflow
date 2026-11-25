import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AuditEntry } from "@marketflow/storage";
import type { Ctx } from "../app.js";
import { HttpError } from "../errors.js";
import { parse } from "../http.js";

// A day ("2026-06-01") or a full UTC time ("2026-06-01T09:30:00Z").
const when = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z)?$/.test(s) && !Number.isNaN(Date.parse(s)), "use a date like 2026-06-01");

const listQuery = z.strictObject({
  action: z.string().regex(/^[a-z_]+(\.[a-z_]*)?$/).optional(), // "price.change", or a group such as "promotion."
  actor: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  subjectType: z.string().regex(/^[a-z_]{1,32}$/).optional(),
  subjectId: z.string().min(1).max(128).optional(),
  q: z.string().trim().max(100).optional(),
  from: when.optional(),
  to: when.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

const view = (e: AuditEntry) => ({
  seq: e.seq,
  at: e.at.toISOString(),
  actor: { id: e.actorId, email: e.actorEmail, role: e.actorRole },
  action: e.action,
  subject: { type: e.subjectType, id: e.subjectId },
  summary: e.summary,
  details: e.details,
});

export function registerAuditRoutes(app: FastifyInstance, { services }: Ctx): void {
  // Who changed what, newest first. Only administrators may read it. It can be read but never written to over HTTP.
  app.get("/admin/audit", { config: { access: ["admin"] } }, async (req) => {
    const q = parse(listQuery, req.query);
    const from = q.from ? new Date(q.from) : undefined;
    const to = q.to ? new Date(q.to) : undefined;
    if (from && to && from >= to) throw new HttpError(400, "VALIDATION_FAILED", "'from' must be before 'to'");
    const { entries, total } = await services.audit.list({
      limit: q.limit,
      offset: q.offset,
      ...(q.action ? { action: q.action } : {}),
      ...(q.actor ? { actorId: q.actor } : {}),
      ...(q.subjectType ? { subjectType: q.subjectType } : {}),
      ...(q.subjectId ? { subjectId: q.subjectId } : {}),
      ...(q.q ? { search: q.q } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    return { entries: entries.map(view), total, limit: q.limit, offset: q.offset, actions: await services.audit.actions() };
  });
}
