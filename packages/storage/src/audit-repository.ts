import type { DatabaseSync } from "node:sqlite";

export interface NewAuditEntry {
  readonly at: Date;
  readonly actorId: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  /** Dotted, like "price.change" or "promotion.delete". */
  readonly action: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly summary: string;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;
  /** The idempotency key of the request, so a repeated request is recorded once. */
  readonly requestKey?: string;
}

export interface AuditEntry {
  readonly seq: number;
  readonly at: Date;
  readonly actorId: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly summary: string;
  readonly details: Record<string, unknown>;
  readonly requestId: string | null;
}

export interface AuditFilter {
  /** An exact action ("price.change") or a group ending in a dot ("promotion."). */
  readonly action?: string;
  readonly actorId?: string;
  readonly subjectType?: string;
  readonly subjectId?: string;
  /** Matched, without regard to case, against the summary and the actor's email. Wildcards are taken literally. */
  readonly search?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly limit: number;
  readonly offset: number;
}

type Row = Record<string, unknown>;
const MAX_DETAILS = 8000;
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function encodeDetails(details: Record<string, unknown> | undefined): string {
  const json = JSON.stringify(details ?? {});
  // An oversized record would be refused by the database; keep a note that it was too big instead of losing the entry.
  return json.length <= MAX_DETAILS ? json : JSON.stringify({ truncated: true, size: json.length });
}

const toEntry = (r: Row): AuditEntry => ({
  seq: Number(r.seq),
  at: new Date(String(r.at)),
  actorId: String(r.actor_id),
  actorEmail: String(r.actor_email),
  actorRole: String(r.actor_role),
  action: String(r.action),
  subjectType: String(r.subject_type),
  subjectId: String(r.subject_id),
  summary: String(r.summary),
  details: JSON.parse(String(r.details)) as Record<string, unknown>,
  requestId: r.request_id === null ? null : String(r.request_id),
});

/** An append-only record of who changed what. The database refuses to edit or delete an entry. */
export class SqliteAudit {
  private readonly insert;

  constructor(private readonly db: DatabaseSync) {
    this.insert = db.prepare(
      `INSERT OR IGNORE INTO audit_log (at, actor_id, actor_email, actor_role, action, subject_type, subject_id, summary, details, request_id, request_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  /** Returns false when the same request was already recorded (a retry), true when a new entry was added. */
  async record(e: NewAuditEntry): Promise<boolean> {
    const result = this.insert.run(
      e.at.toISOString(), e.actorId, e.actorEmail, e.actorRole, e.action, e.subjectType, e.subjectId,
      e.summary.slice(0, 500), encodeDetails(e.details), e.requestId ?? null, e.requestKey ?? null,
    );
    return Number(result.changes) > 0;
  }

  /** Newest first. */
  async list(f: AuditFilter): Promise<{ entries: AuditEntry[]; total: number }> {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (f.action !== undefined) {
      if (f.action.endsWith(".")) {
        where.push("action LIKE ? ESCAPE '\\'");
        args.push(`${escapeLike(f.action)}%`);
      } else {
        where.push("action = ?");
        args.push(f.action);
      }
    }
    if (f.actorId !== undefined) { where.push("actor_id = ?"); args.push(f.actorId); }
    if (f.subjectType !== undefined) { where.push("subject_type = ?"); args.push(f.subjectType); }
    if (f.subjectId !== undefined) { where.push("subject_id = ?"); args.push(f.subjectId); }
    if (f.search) {
      where.push("(lower(summary) LIKE ? ESCAPE '\\' OR lower(actor_email) LIKE ? ESCAPE '\\')");
      const like = `%${escapeLike(f.search.toLowerCase())}%`;
      args.push(like, like);
    }
    if (f.from) { where.push("at >= ?"); args.push(f.from.toISOString()); }
    if (f.to) { where.push("at < ?"); args.push(f.to.toISOString()); }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM audit_log ${clause} ORDER BY seq DESC LIMIT ? OFFSET ?`).all(...args, f.limit, f.offset) as Row[];
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${clause}`).get(...args) as Row).n);
    return { entries: rows.map(toEntry), total };
  }

  /** Every action name that has been recorded, for filter menus. */
  async actions(): Promise<string[]> {
    return (this.db.prepare("SELECT DISTINCT action FROM audit_log ORDER BY action").all() as Row[]).map((r) => String(r.action));
  }
}

/** Which alerts each person has dismissed. The alerts themselves are worked out from live data. */
export class SqliteNotificationState {
  private readonly stmts;

  constructor(private readonly db: DatabaseSync) {
    this.stmts = {
      list: db.prepare("SELECT key FROM notification_dismissals WHERE user_id = ?"),
      add: db.prepare("INSERT OR IGNORE INTO notification_dismissals (user_id, key, dismissed_at) VALUES (?, ?, ?)"),
      clear: db.prepare("DELETE FROM notification_dismissals WHERE user_id = ?"),
      remove: db.prepare("DELETE FROM notification_dismissals WHERE user_id = ? AND key = ?"),
    };
  }

  async dismissed(userId: string): Promise<Set<string>> {
    return new Set((this.stmts.list.all(userId) as Row[]).map((r) => String(r.key)));
  }

  async dismiss(userId: string, keys: readonly string[], at: Date): Promise<void> {
    for (const key of new Set(keys)) this.stmts.add.run(userId, key, at.toISOString());
  }

  async restoreAll(userId: string): Promise<number> {
    return Number(this.stmts.clear.run(userId).changes);
  }

  /** Forgets dismissals for alerts that are no longer active, so a problem that comes back is announced again. */
  async prune(userId: string, activeKeys: ReadonlySet<string>): Promise<number> {
    let removed = 0;
    for (const key of await this.dismissed(userId)) {
      if (!activeKeys.has(key)) removed += Number(this.stmts.remove.run(userId, key).changes);
    }
    return removed;
  }
}
