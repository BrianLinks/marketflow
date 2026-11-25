import { describe, expect, it } from "vitest";
import { openDatabase, SqliteAudit, SqliteNotificationState, SqliteUserRepository, type NewAuditEntry } from "../src/index.js";

const at = (h: number) => new Date(Date.UTC(2026, 5, 1, h));
const entry = (extra: Partial<NewAuditEntry> = {}): NewAuditEntry => ({
  at: at(10), actorId: "u1", actorEmail: "boss@example.com", actorRole: "admin", action: "price.change",
  subjectType: "variant", subjectId: "TEE-RED", summary: "Changed the price of TEE-RED", ...extra,
});

describe("recording", () => {
  it("keeps who, what, to what, and when, with details", async () => {
    const audit = new SqliteAudit(openDatabase());
    expect(await audit.record(entry({ details: { from: 1000, to: 1200 }, requestId: "req-1" }))).toBe(true);
    const { entries, total } = await audit.list({ limit: 10, offset: 0 });
    expect(total).toBe(1);
    expect(entries[0]).toMatchObject({
      actorId: "u1", actorEmail: "boss@example.com", actorRole: "admin", action: "price.change", subjectType: "variant",
      subjectId: "TEE-RED", summary: "Changed the price of TEE-RED", details: { from: 1000, to: 1200 }, requestId: "req-1",
    });
    expect(entries[0]?.at).toEqual(at(10));
    expect(entries[0]?.seq).toBeGreaterThan(0);
  });

  it("lists newest first", async () => {
    const audit = new SqliteAudit(openDatabase());
    for (const n of [1, 2, 3]) await audit.record(entry({ subjectId: `S${n}`, at: at(n) }));
    expect((await audit.list({ limit: 10, offset: 0 })).entries.map((e) => e.subjectId)).toEqual(["S3", "S2", "S1"]);
  });

  it("a repeated request is recorded once, but two different requests are both recorded", async () => {
    const audit = new SqliteAudit(openDatabase());
    expect(await audit.record(entry({ requestKey: "key-1" }))).toBe(true);
    expect(await audit.record(entry({ requestKey: "key-1" }))).toBe(false); // a retry
    expect(await audit.record(entry({ requestKey: "key-2" }))).toBe(true);
    expect(await audit.record(entry({ requestKey: "key-1", subjectId: "TEE-BLUE" }))).toBe(true); // same key, another subject
    expect(await audit.record(entry({ requestKey: "key-1", action: "price.other" }))).toBe(true);
    expect(await audit.record(entry())).toBe(true); // no key: each call is its own change
    expect(await audit.record(entry())).toBe(true);
    expect((await audit.list({ limit: 50, offset: 0 })).total).toBe(6);
  });

  it("an enormous details record is replaced by a note rather than losing the entry", async () => {
    const audit = new SqliteAudit(openDatabase());
    expect(await audit.record(entry({ details: { blob: "x".repeat(20000) } }))).toBe(true);
    expect((await audit.list({ limit: 1, offset: 0 })).entries[0]?.details).toEqual({ truncated: true, size: expect.any(Number) });
  });

  it("an over-long summary is cut, not refused", async () => {
    const audit = new SqliteAudit(openDatabase());
    await audit.record(entry({ summary: "y".repeat(900) }));
    expect((await audit.list({ limit: 1, offset: 0 })).entries[0]?.summary).toHaveLength(500);
  });
});

describe("it cannot be rewritten", () => {
  it("the database refuses to change or remove an entry", async () => {
    const db = openDatabase();
    const audit = new SqliteAudit(db);
    await audit.record(entry());
    expect(() => db.exec("UPDATE audit_log SET summary = 'nothing to see here'")).toThrow(/cannot be changed/);
    expect(() => db.exec("UPDATE audit_log SET actor_email = 'someone.else@example.com'")).toThrow(/cannot be changed/);
    expect(() => db.exec("DELETE FROM audit_log")).toThrow(/cannot be deleted/);
    expect(() => db.exec("DELETE FROM audit_log WHERE seq = 1")).toThrow(/cannot be deleted/);
    expect((await audit.list({ limit: 10, offset: 0 })).entries[0]?.summary).toBe("Changed the price of TEE-RED");
  });

  it("an entry outlives the account that made it", async () => {
    const db = openDatabase();
    const audit = new SqliteAudit(db);
    await new SqliteUserRepository(db).create({ id: "u1", email: "boss@example.com", role: "admin", passwordHash: "x", createdAt: at(1) });
    await audit.record(entry());
    db.exec("DELETE FROM users WHERE id = 'u1'");
    expect((await audit.list({ limit: 10, offset: 0 })).entries[0]).toMatchObject({ actorId: "u1", actorEmail: "boss@example.com" });
  });
});

describe("finding entries", () => {
  async function filled() {
    const audit = new SqliteAudit(openDatabase());
    await audit.record(entry({ action: "price.change", subjectType: "variant", subjectId: "TEE-RED", summary: "Changed the price of TEE-RED", at: at(1) }));
    await audit.record(entry({ action: "promotion.create", subjectType: "promotion", subjectId: "p1", summary: "Created promotion Spring sale", actorId: "u2", actorEmail: "staff@example.com", actorRole: "staff", at: at(2) }));
    await audit.record(entry({ action: "promotion.delete", subjectType: "promotion", subjectId: "p1", summary: "Deleted promotion Spring sale", at: at(3) }));
    await audit.record(entry({ action: "order.ship", subjectType: "order", subjectId: "o1", summary: "Shipped order o1", actorId: "u2", actorEmail: "staff@example.com", actorRole: "staff", at: at(4) }));
    return audit;
  }
  const ids = async (audit: SqliteAudit, f: object) => (await audit.list({ limit: 50, offset: 0, ...f })).entries.map((e) => e.action);

  it("by exact action, or by a whole group", async () => {
    const audit = await filled();
    expect(await ids(audit, { action: "price.change" })).toEqual(["price.change"]);
    expect(await ids(audit, { action: "promotion." })).toEqual(["promotion.delete", "promotion.create"]);
    expect(await ids(audit, { action: "promotion" })).toEqual([]); // not a group: no trailing dot, no exact match
  });

  it("by who, and by what it was done to", async () => {
    const audit = await filled();
    expect(await ids(audit, { actorId: "u2" })).toEqual(["order.ship", "promotion.create"]);
    expect(await ids(audit, { subjectType: "promotion", subjectId: "p1" })).toEqual(["promotion.delete", "promotion.create"]);
    expect(await ids(audit, { subjectType: "order" })).toEqual(["order.ship"]);
  });

  it("by words in the summary or the actor's email, ignoring case", async () => {
    const audit = await filled();
    expect(await ids(audit, { search: "SPRING" })).toEqual(["promotion.delete", "promotion.create"]);
    expect(await ids(audit, { search: "staff@" })).toEqual(["order.ship", "promotion.create"]);
  });

  it("wildcards and quotes in a search are plain text", async () => {
    const audit = await filled();
    for (const odd of ["%", "_", "p%e", "\\", "'; DROP TABLE audit_log; --", "' OR '1'='1"]) expect(await ids(audit, { search: odd }), odd).toEqual([]);
    expect((await audit.list({ limit: 50, offset: 0 })).total).toBe(4);
  });

  it("by time, with the end not included", async () => {
    const audit = await filled();
    expect(await ids(audit, { from: at(2), to: at(4) })).toEqual(["promotion.delete", "promotion.create"]);
  });

  it("pages, reports the full count, and lists the actions that exist", async () => {
    const audit = await filled();
    const page = await audit.list({ limit: 2, offset: 1 });
    expect(page.entries.map((e) => e.action)).toEqual(["promotion.delete", "promotion.create"]);
    expect(page.total).toBe(4);
    expect(await audit.actions()).toEqual(["order.ship", "price.change", "promotion.create", "promotion.delete"]);
  });
});

describe("notification dismissals", () => {
  async function setup() {
    const db = openDatabase();
    const users = new SqliteUserRepository(db);
    for (const id of ["a", "b"]) await users.create({ id, email: `${id}@example.com`, role: "staff", passwordHash: "x", createdAt: at(1) });
    return { db, state: new SqliteNotificationState(db) };
  }

  it("each person keeps their own", async () => {
    const { state } = await setup();
    await state.dismiss("a", ["stock:X:out", "books:unbalanced"], at(2));
    await state.dismiss("b", ["stock:Y:out"], at(2));
    expect([...(await state.dismissed("a"))].sort()).toEqual(["books:unbalanced", "stock:X:out"]);
    expect([...(await state.dismissed("b"))]).toEqual(["stock:Y:out"]);
  });

  it("dismissing twice is harmless", async () => {
    const { state } = await setup();
    await state.dismiss("a", ["k", "k"], at(2));
    await state.dismiss("a", ["k"], at(3));
    expect((await state.dismissed("a")).size).toBe(1);
  });

  it("bringing them all back only affects that person", async () => {
    const { state } = await setup();
    await state.dismiss("a", ["k1", "k2"], at(2));
    await state.dismiss("b", ["k1"], at(2));
    expect(await state.restoreAll("a")).toBe(2);
    expect((await state.dismissed("a")).size).toBe(0);
    expect((await state.dismissed("b")).size).toBe(1);
  });

  it("forgets dismissals for alerts that are no longer active, so a returning problem is announced again", async () => {
    const { state } = await setup();
    await state.dismiss("a", ["gone", "still"], at(2));
    expect(await state.prune("a", new Set(["still", "other"]))).toBe(1);
    expect([...(await state.dismissed("a"))]).toEqual(["still"]);
  });

  it("disappear with the account", async () => {
    const { db, state } = await setup();
    await state.dismiss("a", ["k"], at(2));
    db.exec("DELETE FROM users WHERE id = 'a'");
    expect((await state.dismissed("a")).size).toBe(0);
  });

  it("cannot be recorded for an account that does not exist", async () => {
    const { state } = await setup();
    await expect(state.dismiss("ghost", ["k"], at(2))).rejects.toThrow();
  });
});
