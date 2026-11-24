import type { DatabaseSync } from "node:sqlite";

export type PurchaseOrderStatus = "ordered" | "received" | "cancelled";

export interface PurchaseOrder {
  readonly id: string;
  readonly sku: string;
  readonly qty: number;
  readonly status: PurchaseOrderStatus;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly receivedAt: Date | null;
}

export interface OutboxMessage {
  readonly id: string;
  readonly kind: string;
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly createdBy: string;
  readonly createdAt: Date;
}

type Row = Record<string, unknown>;
const toPo = (r: Row): PurchaseOrder => ({
  id: String(r.id),
  sku: String(r.sku),
  qty: Number(r.qty),
  status: r.status as PurchaseOrderStatus,
  createdBy: String(r.created_by),
  createdAt: new Date(String(r.created_at)),
  receivedAt: r.received_at ? new Date(String(r.received_at)) : null,
});
const toMessage = (r: Row): OutboxMessage => ({
  id: String(r.id),
  kind: String(r.kind),
  recipient: String(r.recipient),
  subject: String(r.subject),
  body: String(r.body),
  createdBy: String(r.created_by),
  createdAt: new Date(String(r.created_at)),
});

/** Purchase orders (stock on its way in) and the local outbox of supplier messages. */
export class SqliteOps {
  private readonly stmts;

  constructor(db: DatabaseSync) {
    this.stmts = {
      insertPo: db.prepare("INSERT INTO purchase_orders (id, sku, qty, status, created_by, created_at) VALUES (?, ?, ?, 'ordered', ?, ?)"),
      getPo: db.prepare("SELECT * FROM purchase_orders WHERE id = ?"),
      receivePo: db.prepare("UPDATE purchase_orders SET status = 'received', received_at = ? WHERE id = ? AND status = 'ordered'"),
      cancelPo: db.prepare("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ? AND status = 'ordered'"),
      listPo: db.prepare("SELECT * FROM purchase_orders ORDER BY rowid DESC LIMIT ? OFFSET ?"),
      listPoByStatus: db.prepare("SELECT * FROM purchase_orders WHERE status = ? ORDER BY rowid DESC LIMIT ? OFFSET ?"),
      insertMsg: db.prepare("INSERT INTO outbox (id, kind, recipient, subject, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      getMsg: db.prepare("SELECT * FROM outbox WHERE id = ?"),
      listMsg: db.prepare("SELECT * FROM outbox ORDER BY rowid DESC LIMIT ? OFFSET ?"),
    };
  }

  async createPurchaseOrder(po: { id: string; sku: string; qty: number; createdBy: string; at: Date }): Promise<PurchaseOrder> {
    this.stmts.insertPo.run(po.id, po.sku, po.qty, po.createdBy, po.at.toISOString());
    return toPo(this.stmts.getPo.get(po.id) as Row);
  }

  async getPurchaseOrder(id: string): Promise<PurchaseOrder | undefined> {
    const row = this.stmts.getPo.get(id);
    return row ? toPo(row) : undefined;
  }

  /** Marks an ordered purchase order received. Returns false if it was not in the "ordered" state. */
  async markReceived(id: string, at: Date): Promise<boolean> {
    return Number(this.stmts.receivePo.run(at.toISOString(), id).changes) > 0;
  }

  async cancelPurchaseOrder(id: string): Promise<boolean> {
    return Number(this.stmts.cancelPo.run(id).changes) > 0;
  }

  async listPurchaseOrders(limit: number, offset: number, status?: PurchaseOrderStatus): Promise<PurchaseOrder[]> {
    const rows = status ? this.stmts.listPoByStatus.all(status, limit, offset) : this.stmts.listPo.all(limit, offset);
    return rows.map(toPo);
  }

  async addMessage(m: Omit<OutboxMessage, "createdAt"> & { at: Date }): Promise<OutboxMessage> {
    this.stmts.insertMsg.run(m.id, m.kind, m.recipient, m.subject, m.body, m.createdBy, m.at.toISOString());
    return { id: m.id, kind: m.kind, recipient: m.recipient, subject: m.subject, body: m.body, createdBy: m.createdBy, createdAt: m.at };
  }

  async getMessage(id: string): Promise<OutboxMessage | undefined> {
    const row = this.stmts.getMsg.get(id);
    return row ? toMessage(row) : undefined;
  }

  async listMessages(limit: number, offset: number): Promise<OutboxMessage[]> {
    return this.stmts.listMsg.all(limit, offset).map(toMessage);
  }
}
