import type { Money } from "@marketflow/money";
import type { Order } from "./order.js";

/** What the order service needs from inventory. InventoryService satisfies this as-is. */
export interface InventoryPort {
  reserve(req: { key: string; sku: string; qty: number }): Promise<{ id: string }>;
  commit(reservationId: string): Promise<unknown>;
  release(reservationId: string): Promise<unknown>;
  /** Keep a hold alive until at least `until`; refuses a hold that has already lapsed. */
  extend(reservationId: string, until: Date): Promise<unknown>;
  /** Hold the stock until it is shipped or released. */
  pin(reservationId: string): Promise<unknown>;
}

export interface PaymentRequest {
  readonly key: string;
  readonly orderId: string;
  readonly amount: Money;
  /** Which payment method to charge, e.g. a card token. */
  readonly method?: string;
}

export type PaymentResult =
  | { readonly status: "approved"; readonly reference: string }
  | { readonly status: "declined"; readonly reason: string };

export interface PaymentPort {
  charge(req: PaymentRequest): Promise<PaymentResult>;
}

export interface OrderRepository {
  get(id: string): Promise<Order | undefined>;
  save(order: Order): Promise<void>;
}

export class InMemoryOrderRepository implements OrderRepository {
  private readonly rows = new Map<string, Order>();
  async get(id: string): Promise<Order | undefined> {
    return this.rows.get(id);
  }
  async save(order: Order): Promise<void> {
    this.rows.set(order.id, order);
  }
}

/** Read-side queries, kept apart from OrderRepository so simple stores need not implement them. */
export interface OrderListing {
  listByCustomer(customerId: string, limit: number, offset: number): Promise<Order[]>;
  listAll(limit: number, offset: number): Promise<Order[]>;
}
