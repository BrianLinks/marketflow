import type { PaidOrder, ReturnRecord } from "./types.js";

/** Everything the books know about one order. Replaced as a whole whenever it changes. */
export interface OrderBooks {
  readonly paid: PaidOrder;
  readonly fulfilledAt: Date | null;
  readonly cancelled: boolean;
  /** Units already returned, by SKU. */
  readonly returned: Readonly<Record<string, number>>;
  readonly shippingRefunded: boolean;
  readonly returns: readonly ReturnRecord[];
}

/** A request that already succeeded, kept so a repeat gets the same answer even after a restart. */
export interface StoredRequest {
  readonly fingerprint: string;
  readonly result: ReturnRecord | null;
}

export interface ReturnStore {
  getBooks(orderId: string): OrderBooks | undefined;
  saveBooks(orderId: string, books: OrderBooks): void;
  getRequest(key: string): StoredRequest | undefined;
  saveRequest(key: string, request: StoredRequest): void;
  /** Runs `fn` so that everything it writes (here and in the journal and settlement log) lands together or not at all. */
  atomically<T>(fn: () => T): T;
}

export class InMemoryReturnStore implements ReturnStore {
  private readonly books = new Map<string, OrderBooks>();
  private readonly requests = new Map<string, StoredRequest>();

  getBooks(orderId: string): OrderBooks | undefined {
    return this.books.get(orderId);
  }
  saveBooks(orderId: string, books: OrderBooks): void {
    this.books.set(orderId, books);
  }
  getRequest(key: string): StoredRequest | undefined {
    return this.requests.get(key);
  }
  saveRequest(key: string, request: StoredRequest): void {
    this.requests.set(key, request);
  }
  atomically<T>(fn: () => T): T {
    return fn();
  }
}
