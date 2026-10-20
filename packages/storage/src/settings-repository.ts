import type { DatabaseSync } from "node:sqlite";

/** Holds the store's pricing settings as one JSON document. The caller validates its shape. */
export class SqlitePricingSettings {
  private readonly select;
  private readonly upsert;

  constructor(db: DatabaseSync) {
    this.select = db.prepare("SELECT body FROM pricing_settings WHERE id = 1");
    this.upsert = db.prepare(
      `INSERT INTO pricing_settings (id, body, updated_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
    );
  }

  async get(): Promise<unknown | undefined> {
    const row = this.select.get() as { body: string } | undefined;
    return row ? JSON.parse(row.body) : undefined;
  }

  async save(settings: unknown, at: Date): Promise<void> {
    this.upsert.run(JSON.stringify(settings), at.toISOString());
  }
}
