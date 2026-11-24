import type { DatabaseSync } from "node:sqlite";
import { StorageError } from "./errors.js";

export type Role = "admin" | "staff" | "customer";

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

const toUser = (r: Record<string, unknown>): UserRecord => ({
  id: String(r.id),
  email: String(r.email),
  role: r.role as Role,
  passwordHash: String(r.password_hash),
  createdAt: new Date(String(r.created_at)),
});

export class SqliteUserRepository {
  private readonly insert;
  private readonly byEmail;
  private readonly byId;
  private readonly updateRole;

  constructor(db: DatabaseSync) {
    this.insert = db.prepare("INSERT INTO users (id, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)");
    this.byEmail = db.prepare("SELECT * FROM users WHERE email = ?");
    this.byId = db.prepare("SELECT * FROM users WHERE id = ?");
    this.updateRole = db.prepare("UPDATE users SET role = ? WHERE id = ?");
  }

  /** Emails are unique regardless of letter case. A second registration throws DUPLICATE. */
  async create(user: UserRecord): Promise<void> {
    try {
      this.insert.run(user.id, user.email.trim(), user.role, user.passwordHash, user.createdAt.toISOString());
    } catch (error) {
      if (error instanceof Error && /UNIQUE/i.test(error.message)) {
        throw new StorageError("DUPLICATE", "a user with that email already exists");
      }
      throw error;
    }
  }

  async findByEmail(email: string): Promise<UserRecord | undefined> {
    const row = this.byEmail.get(email.trim());
    return row ? toUser(row) : undefined;
  }

  async findById(id: string): Promise<UserRecord | undefined> {
    const row = this.byId.get(id);
    return row ? toUser(row) : undefined;
  }

  async setRole(id: string, role: Role): Promise<void> {
    this.updateRole.run(role, id);
  }

  /** Looks up many users at once, for showing names next to orders. Unknown ids are simply absent. */
  async findByIds(ids: readonly string[]): Promise<Map<string, UserRecord>> {
    const out = new Map<string, UserRecord>();
    for (const id of new Set(ids)) {
      const row = this.byId.get(id);
      if (row) out.set(id, toUser(row));
    }
    return out;
  }
}
