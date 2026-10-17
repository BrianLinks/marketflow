export type InventoryErrorCode =
  | "INVALID_QUANTITY"
  | "INSUFFICIENT_STOCK"
  | "RESERVATION_NOT_FOUND"
  | "RESERVATION_EXPIRED"
  | "INVALID_STATE"
  | "IDEMPOTENCY_CONFLICT"
  | "BELOW_RESERVED";

export class InventoryError extends Error {
  constructor(
    readonly code: InventoryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Append-only record of every change to on-hand stock. */
export interface StockEntry {
  readonly seq: number;
  readonly sku: string;
  readonly delta: number;
  readonly reason: "receive" | "adjust" | "commit";
  readonly ref: string;
  readonly at: Date;
}

export type ReservationStatus = "active" | "committed" | "released" | "expired";

export interface Reservation {
  readonly id: string;
  readonly key: string;
  readonly sku: string;
  readonly qty: number;
  readonly expiresAt: Date;
  readonly status: ReservationStatus;
}

/** Operations available inside one atomic unit of work. */
export interface InventoryTx {
  append(entry: Omit<StockEntry, "seq">): StockEntry;
  entries(sku?: string): readonly StockEntry[];
  onHand(sku: string): number;
  reservations(): readonly Reservation[];
  getReservation(id: string): Reservation | undefined;
  findByKey(key: string): Reservation | undefined;
  putReservation(r: Reservation): void;
}

/**
 * A store runs each callback atomically and serially. If the callback throws,
 * every change it made is rolled back. A SQLite adapter will implement the same
 * contract with real transactions.
 */
export interface InventoryStore {
  transaction<T>(fn: (tx: InventoryTx) => T): Promise<T>;
}
