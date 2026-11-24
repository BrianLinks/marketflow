import {
  InventoryError,
  type InventoryStore,
  type InventoryTx,
  type Reservation,
} from "./types.js";

/** A reservation that never expires: the stock stays held until it is committed or released. */
export const NO_EXPIRY = new Date("9999-12-31T23:59:59.999Z");

export interface StockLevel {
  readonly onHand: number;
  readonly reserved: number;
  readonly available: number;
}

export interface ReserveRequest {
  readonly key: string; // idempotency key
  readonly sku: string;
  readonly qty: number;
}

export interface InventoryOptions {
  readonly clock?: () => Date;
  readonly ttlMs?: number;
  readonly newId?: () => string;
}

function assertQty(qty: number): void {
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new InventoryError("INVALID_QUANTITY", `quantity must be a positive integer, got ${qty}`);
  }
}

export class InventoryService {
  private readonly clock: () => Date;
  private readonly ttlMs: number;
  private readonly newId: () => string;

  constructor(
    private readonly store: InventoryStore,
    options: InventoryOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? 15 * 60 * 1000;
    this.newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  }

  async receive(sku: string, qty: number, ref: string): Promise<void> {
    assertQty(qty);
    await this.store.transaction((tx) => {
      tx.append({ sku, delta: qty, reason: "receive", ref, at: this.clock() });
    });
  }

  /**
   * Like `receive`, but safe to repeat: a receipt with the same SKU and reference is recorded once.
   * Used when the reference is unique by construction, such as a return line.
   */
  async receiveOnce(sku: string, qty: number, ref: string): Promise<void> {
    assertQty(qty);
    await this.store.transaction((tx) => {
      if (tx.entries(sku).some((e) => e.reason === "receive" && e.ref === ref)) return;
      tx.append({ sku, delta: qty, reason: "receive", ref, at: this.clock() });
    });
  }

  /** Signed correction (stock-take). Cannot push on-hand below what is reserved. */
  async adjust(sku: string, delta: number, ref: string): Promise<void> {
    if (!Number.isSafeInteger(delta) || delta === 0) {
      throw new InventoryError("INVALID_QUANTITY", "adjustment must be a non-zero integer");
    }
    await this.store.transaction((tx) => {
      this.expireInTx(tx, sku);
      if (tx.onHand(sku) + delta < this.reservedInTx(tx, sku)) {
        throw new InventoryError("BELOW_RESERVED", `adjustment would drop ${sku} below reserved stock`);
      }
      tx.append({ sku, delta, reason: "adjust", ref, at: this.clock() });
    });
  }

  async reserve(req: ReserveRequest): Promise<Reservation> {
    assertQty(req.qty);
    return this.store.transaction((tx) => {
      const existing = tx.findByKey(req.key);
      if (existing) {
        if (existing.sku !== req.sku || existing.qty !== req.qty) {
          throw new InventoryError("IDEMPOTENCY_CONFLICT", `key ${req.key} was used with different parameters`);
        }
        return existing;
      }
      this.expireInTx(tx, req.sku);
      const available = tx.onHand(req.sku) - this.reservedInTx(tx, req.sku);
      if (req.qty > available) {
        throw new InventoryError("INSUFFICIENT_STOCK", `only ${available} of ${req.sku} available`);
      }
      const reservation: Reservation = {
        id: this.newId(),
        key: req.key,
        sku: req.sku,
        qty: req.qty,
        expiresAt: new Date(this.clock().getTime() + this.ttlMs),
        status: "active",
      };
      tx.putReservation(reservation);
      return reservation;
    });
  }

  /**
   * Keeps a reservation alive until at least `until`. It never shortens a hold, so repeating it is harmless,
   * and it refuses a hold that has already lapsed, because that stock may have been sold to someone else.
   */
  extend(id: string, until: Date): Promise<Reservation> {
    return this.store.transaction((tx) => {
      const r = this.mustFind(tx, id);
      if (r.status !== "active") throw new InventoryError("INVALID_STATE", `reservation is ${r.status}`);
      if (r.expiresAt.getTime() <= this.clock().getTime()) {
        throw new InventoryError("RESERVATION_EXPIRED", `reservation ${id} expired`);
      }
      if (until.getTime() <= r.expiresAt.getTime()) return r;
      const next: Reservation = { ...r, expiresAt: until };
      tx.putReservation(next);
      return next;
    });
  }

  /** Holds the stock until it is shipped or released. Used once an order is paid. */
  pin(id: string): Promise<Reservation> {
    return this.extend(id, NO_EXPIRY);
  }

  /** Turns an active reservation into a permanent stock deduction. Repeating it is a no-op. */
  commit(id: string): Promise<Reservation> {
    return this.store.transaction((tx) => {
      const r = this.mustFind(tx, id);
      if (r.status === "committed") return r;
      if (r.status !== "active") throw new InventoryError("INVALID_STATE", `reservation is ${r.status}`);
      if (r.expiresAt.getTime() <= this.clock().getTime()) {
        tx.putReservation({ ...r, status: "expired" });
        throw new InventoryError("RESERVATION_EXPIRED", `reservation ${id} expired`);
      }
      tx.append({ sku: r.sku, delta: -r.qty, reason: "commit", ref: r.id, at: this.clock() });
      const done: Reservation = { ...r, status: "committed" };
      tx.putReservation(done);
      return done;
    });
  }

  /** Gives reserved stock back. Repeating it is a no-op; a committed reservation cannot be released. */
  release(id: string): Promise<Reservation> {
    return this.store.transaction((tx) => {
      const r = this.mustFind(tx, id);
      if (r.status === "released" || r.status === "expired") return r;
      if (r.status === "committed") throw new InventoryError("INVALID_STATE", "reservation already committed");
      const done: Reservation = { ...r, status: "released" };
      tx.putReservation(done);
      return done;
    });
  }

  /** Marks every overdue active reservation as expired. Returns how many. */
  expireDue(): Promise<number> {
    return this.store.transaction((tx) => this.expireInTx(tx));
  }

  level(sku: string): Promise<StockLevel> {
    return this.store.transaction((tx) => {
      this.expireInTx(tx, sku);
      const onHand = tx.onHand(sku);
      const reserved = this.reservedInTx(tx, sku);
      return { onHand, reserved, available: onHand - reserved };
    });
  }

  /** Checks the invariants; returns a list of violations (empty means healthy). */
  verifyInvariants(): Promise<string[]> {
    return this.store.transaction((tx) => {
      const problems: string[] = [];
      const skus = new Set([...tx.entries().map((e) => e.sku), ...tx.reservations().map((r) => r.sku)]);
      for (const sku of skus) {
        const onHand = tx.onHand(sku);
        const reserved = this.reservedInTx(tx, sku);
        const ledgerSum = tx.entries(sku).reduce((s, e) => s + e.delta, 0);
        if (onHand < 0) problems.push(`${sku}: on-hand is negative (${onHand})`);
        if (reserved < 0) problems.push(`${sku}: reserved is negative (${reserved})`);
        if (reserved > onHand) problems.push(`${sku}: reserved ${reserved} exceeds on-hand ${onHand}`);
        if (ledgerSum !== onHand) problems.push(`${sku}: ledger sum ${ledgerSum} != on-hand ${onHand}`);
      }
      return problems;
    });
  }

  private mustFind(tx: InventoryTx, id: string): Reservation {
    const r = tx.getReservation(id);
    if (!r) throw new InventoryError("RESERVATION_NOT_FOUND", `no reservation ${id}`);
    return r;
  }

  private reservedInTx(tx: InventoryTx, sku: string): number {
    const now = this.clock().getTime();
    return tx
      .reservations()
      .filter((r) => r.sku === sku && r.status === "active" && r.expiresAt.getTime() > now)
      .reduce((s, r) => s + r.qty, 0);
  }

  private expireInTx(tx: InventoryTx, sku?: string): number {
    const now = this.clock().getTime();
    let count = 0;
    for (const r of tx.reservations()) {
      if (r.status === "active" && r.expiresAt.getTime() <= now && (sku === undefined || r.sku === sku)) {
        tx.putReservation({ ...r, status: "expired" });
        count++;
      }
    }
    return count;
  }
}
