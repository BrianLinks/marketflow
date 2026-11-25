import type { DatabaseSync } from "node:sqlite";
import { StorageError } from "./errors.js";
import { inTransaction } from "./transaction.js";

export interface Migration {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: "inventory ledger, reservations and orders",
    sql: `
CREATE TABLE stock_entries (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  sku    TEXT    NOT NULL,
  delta  INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT    NOT NULL CHECK (reason IN ('receive', 'adjust', 'commit')),
  ref    TEXT    NOT NULL,
  at     TEXT    NOT NULL
);
CREATE INDEX idx_stock_entries_sku ON stock_entries (sku);

-- Defence in depth: the database itself refuses what the domain rules already forbid.
CREATE TRIGGER stock_never_negative AFTER INSERT ON stock_entries
BEGIN
  SELECT RAISE(ABORT, 'stock cannot go negative')
  WHERE (SELECT SUM(delta) FROM stock_entries WHERE sku = NEW.sku) < 0;
END;
CREATE TRIGGER stock_entries_append_only_update BEFORE UPDATE ON stock_entries
BEGIN SELECT RAISE(ABORT, 'the stock ledger is append-only'); END;
CREATE TRIGGER stock_entries_append_only_delete BEFORE DELETE ON stock_entries
BEGIN SELECT RAISE(ABORT, 'the stock ledger is append-only'); END;

CREATE TABLE reservations (
  id         TEXT    PRIMARY KEY,
  key        TEXT    NOT NULL UNIQUE,
  sku        TEXT    NOT NULL,
  qty        INTEGER NOT NULL CHECK (qty > 0),
  expires_at TEXT    NOT NULL,
  status     TEXT    NOT NULL CHECK (status IN ('active', 'committed', 'released', 'expired'))
);
CREATE INDEX idx_reservations_sku_status ON reservations (sku, status);

CREATE TABLE orders (
  id      TEXT    PRIMARY KEY,
  state   TEXT    NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  body    TEXT    NOT NULL
);
`,
  },
  {
    id: 2,
    name: "users, catalog, and order ownership",
    sql: `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'customer')),
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE categories (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE products (
  id          TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES categories (id),
  body        TEXT NOT NULL
);
CREATE TABLE variants (
  sku        TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products (id),
  body       TEXT NOT NULL
);
CREATE INDEX idx_variants_product ON variants (product_id);

ALTER TABLE orders ADD COLUMN customer_id TEXT;
CREATE INDEX idx_orders_customer ON orders (customer_id);
`,
  },
  {
    id: 3,
    name: "promotion usage and pricing settings",
    sql: `
CREATE TABLE promotion_usage (
  promotion_id TEXT NOT NULL,
  order_id     TEXT NOT NULL,
  customer_id  TEXT NOT NULL,
  at           TEXT NOT NULL,
  PRIMARY KEY (promotion_id, order_id)
);
CREATE INDEX idx_promotion_usage_customer ON promotion_usage (promotion_id, customer_id);

CREATE TABLE pricing_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    id: 4,
    name: "refund books: journal, settlements, return state",
    sql: `
CREATE TABLE journal_postings (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  ref         TEXT NOT NULL UNIQUE,
  order_id    TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('sale', 'refund', 'cancellation')),
  at          TEXT NOT NULL,
  currency    TEXT NOT NULL,
  fingerprint TEXT NOT NULL
);
CREATE INDEX idx_journal_postings_order ON journal_postings (order_id);

CREATE TABLE journal_lines (
  posting_seq INTEGER NOT NULL REFERENCES journal_postings (seq),
  line_no     INTEGER NOT NULL,
  account     TEXT    NOT NULL,
  debit       INTEGER NOT NULL CHECK (debit >= 0),
  credit      INTEGER NOT NULL CHECK (credit >= 0),
  CHECK (NOT (debit > 0 AND credit > 0)),
  PRIMARY KEY (posting_seq, line_no)
);

CREATE TABLE settlement_records (
  ref      TEXT PRIMARY KEY,
  amount   INTEGER NOT NULL,
  currency TEXT NOT NULL,
  at       TEXT NOT NULL
);

-- The books can be added to, never rewritten.
CREATE TRIGGER journal_postings_append_only_update BEFORE UPDATE ON journal_postings
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
CREATE TRIGGER journal_postings_append_only_delete BEFORE DELETE ON journal_postings
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
CREATE TRIGGER journal_lines_append_only_update BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
CREATE TRIGGER journal_lines_append_only_delete BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
CREATE TRIGGER settlement_records_append_only_update BEFORE UPDATE ON settlement_records
BEGIN SELECT RAISE(ABORT, 'settlement records are append-only'); END;
CREATE TRIGGER settlement_records_append_only_delete BEFORE DELETE ON settlement_records
BEGIN SELECT RAISE(ABORT, 'settlement records are append-only'); END;

CREATE TABLE return_books (
  order_id TEXT PRIMARY KEY,
  body     TEXT NOT NULL
);
CREATE TABLE return_requests (
  key         TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  result      TEXT
);
`,
  },
  {
    id: 5,
    name: "dashboard support: order dates, purchase orders, supplier outbox",
    sql: `
ALTER TABLE orders ADD COLUMN created_at TEXT;
UPDATE orders SET created_at = json_extract(body, '$.history[0].at') WHERE created_at IS NULL;
CREATE INDEX idx_orders_created ON orders (created_at);
CREATE INDEX idx_orders_state ON orders (state);
CREATE INDEX idx_journal_postings_at ON journal_postings (at);

CREATE TABLE purchase_orders (
  id          TEXT PRIMARY KEY,
  sku         TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  status      TEXT NOT NULL CHECK (status IN ('ordered', 'received', 'cancelled')),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  received_at TEXT
);
CREATE INDEX idx_purchase_orders_sku ON purchase_orders (sku, status);

-- Messages the shop would send to suppliers. Nothing is emailed; they are kept here for staff to review.
CREATE TABLE outbox (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  recipient  TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    id: 6,
    name: "audit trail and notification dismissals",
    sql: `
-- Who did what, and when. Entries can be added but never changed or removed: the database itself refuses.
CREATE TABLE audit_log (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  actor_email  TEXT NOT NULL,   -- kept here so an entry still makes sense if the account is ever removed
  actor_role   TEXT NOT NULL,
  action       TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id   TEXT NOT NULL,
  summary      TEXT NOT NULL,
  details      TEXT NOT NULL DEFAULT '{}' CHECK (length(details) <= 8192),
  request_id   TEXT,
  request_key  TEXT
);
-- Repeating a request with the same idempotency key must not record the same change twice.
CREATE UNIQUE INDEX idx_audit_replay ON audit_log (action, subject_id, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX idx_audit_subject ON audit_log (subject_type, subject_id);
CREATE INDEX idx_audit_actor ON audit_log (actor_id);
CREATE INDEX idx_audit_action ON audit_log (action);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log entries cannot be changed'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log entries cannot be deleted'); END;

-- Alerts a person has dismissed. The alerts themselves are worked out from live data; only the dismissal is stored.
CREATE TABLE notification_dismissals (
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key          TEXT NOT NULL,
  dismissed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
`,
  },
];

/** Applies pending migrations in order, each in its own transaction. Returns the ids applied. */
export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number[] {
  let previous = 0;
  for (const m of migrations) {
    if (!Number.isSafeInteger(m.id) || m.id <= previous) {
      throw new StorageError("INVALID_MIGRATIONS", `migration ids must be unique and ascending (saw ${m.id} after ${previous})`);
    }
    previous = m.id;
  }

  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const applied = new Set((db.prepare("SELECT id FROM schema_migrations").all() as { id: number }[]).map((r) => r.id));
  const known = new Set(migrations.map((m) => m.id));
  for (const id of applied) {
    if (!known.has(id)) {
      throw new StorageError("SCHEMA_TOO_NEW", `database has migration ${id}, which this version of the code does not know`);
    }
  }

  const done: number[] = [];
  const record = db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)");
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    inTransaction(db, () => {
      db.exec(m.sql);
      record.run(m.id, m.name, new Date().toISOString());
    });
    done.push(m.id);
  }
  return done;
}
