import type { InventoryStore, InventoryTx, Reservation, StockEntry } from "./types.js";

interface State {
  entries: StockEntry[];
  reservations: Map<string, Reservation>;
  seq: number;
}

export class InMemoryInventoryStore implements InventoryStore {
  private state: State = { entries: [], reservations: new Map(), seq: 0 };
  private tail: Promise<unknown> = Promise.resolve();

  transaction<T>(fn: (tx: InventoryTx) => T): Promise<T> {
    const run = async (): Promise<T> => {
      // Entries and reservations are immutable objects, so a shallow copy is a safe snapshot.
      const snapshot: State = {
        entries: [...this.state.entries],
        reservations: new Map(this.state.reservations),
        seq: this.state.seq,
      };
      try {
        const result = fn(this.tx());
        if (typeof (result as { then?: unknown } | null)?.then === "function") {
          throw new Error("transaction callback must be synchronous");
        }
        return result;
      } catch (error) {
        this.state = snapshot;
        throw error;
      }
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private tx(): InventoryTx {
    const s = this.state;
    return {
      append: (entry) => {
        const full: StockEntry = { ...entry, seq: ++s.seq };
        s.entries.push(full);
        return full;
      },
      entries: (sku) => (sku === undefined ? s.entries : s.entries.filter((e) => e.sku === sku)),
      onHand: (sku) => s.entries.reduce((sum, e) => (e.sku === sku ? sum + e.delta : sum), 0),
      reservations: () => [...s.reservations.values()],
      getReservation: (id) => s.reservations.get(id),
      findByKey: (key) => [...s.reservations.values()].find((r) => r.key === key),
      putReservation: (r) => void s.reservations.set(r.id, r),
    };
  }
}
