export interface Money {
  amount: number;
  currency: string;
}

export type Role = "admin" | "staff" | "customer";
export interface User {
  id: string;
  email: string;
  role: Role;
}

export interface Kpis {
  updatedAt: string;
  productsLive: { value: number; skus: number };
  lowStock: { count: number; outOfStock: number; thresholdDays: number };
  monthlyRevenue: { amount: Money; previousSamePeriod: Money; previousMonthTotal: Money; changePct: number | null };
  ordersAwaiting: { count: number; newToday: number };
}

export interface SalesTrend {
  month: string;
  previousMonth: string;
  nextMonth: string;
  days: Array<{ date: string; net: Money; orders: number }>;
  total: Money;
  orders: number;
}

export interface PromotionStats {
  days: number;
  couponUsage: { ratePct: number | null; promoOrders: number; paidOrders: number; changePct: number | null };
  conversion: { ratePct: number | null; cartsPaid: number; cartsCreated: number; changePct: number | null };
  revenue: { amount: Money; orders: number; changePct: number | null };
  avgDiscount: { amount: Money; changePct: number | null };
}

export type StockStatus = "out" | "critical" | "low" | "ok";
export interface StockItem {
  sku: string;
  name: string;
  label: string;
  onHand: number;
  reserved: number;
  available: number;
  onOrder: number;
  soldPerDay: number;
  daysOfCover: number | null;
  coverPct: number;
  severity: StockStatus;
  suggestedQty: number | null;
}
export interface InventoryWarnings {
  thresholdDays: number;
  total: number;
  items: StockItem[];
}
export interface StockList {
  items: StockItem[];
}

export interface Segment {
  key: string;
  label: string;
  description: string;
  count: number;
  sharePct: number;
  newThisWeek: number;
}
export interface Segments {
  total: number;
  segments: Segment[];
}

export type OrderState = "cart" | "reserved" | "paid" | "fulfilled" | "cancelled" | "returned";
export interface QuoteView {
  subtotal: Money;
  discountTotal: Money;
  shipping: Money;
  taxTotal: Money;
  total: Money;
  appliedPromotions: Array<{ id: string; name: string; discount: Money }>;
}
export interface OrderView {
  id: string;
  state: OrderState;
  currency: string;
  customerId: string | null;
  customerEmail?: string | null;
  lines: Array<{ sku: string; qty: number; unitPrice: Money; lineTotal: Money }>;
  subtotal: Money;
  quote: QuoteView | null;
  payable: Money;
  paidAmount: Money | null;
  refundDue: Money | null;
  history: Array<{ from: OrderState | null; to: OrderState; at: string }>;
}
export interface OrderList {
  orders: OrderView[];
  limit: number;
  offset: number;
}
export interface RefundSummary {
  orderId: string;
  captured: Money;
  refunded: Money;
  fees: Money;
  kept: Money;
  purchasedUnits: number;
  returnedUnits: number;
  returns: Array<{ id: string; at: string; netRefund: Money }>;
}

export interface VariantView {
  sku: string;
  attributes: Record<string, string>;
  weightGrams: number;
  taxCategory: string;
  price: Money | null;
}
export interface ProductView {
  id: string;
  name: string;
  categoryId: string;
  active: boolean;
  variants: VariantView[];
}

export interface PurchaseOrder {
  id: string;
  sku: string;
  qty: number;
  status: "ordered" | "received" | "cancelled";
  createdBy: string;
  createdAt: string;
  receivedAt: string | null;
}
export interface OutboxMessage {
  id: string;
  recipient: string;
  subject: string;
  body: string;
  createdAt: string;
}
export interface Category {
  id: string;
  name: string;
  parentId: string | null;
}

export type SegmentKey = "none" | "first" | "repeat" | "loyal";
export interface CustomerRow {
  id: string;
  email: string;
  joinedAt: string;
  paidOrders: number;
  lastPaidAt: string | null;
  spend: Money;
  segment: SegmentKey;
}
export interface CustomerList {
  customers: CustomerRow[];
  total: number;
  limit: number;
  offset: number;
}
export interface CustomerDetail {
  customer: CustomerRow;
  moreOrders: boolean;
  orders: Array<{ id: string; state: OrderState; payable: Money; items: number; placedAt: string | null }>;
}

export type PromoTarget = { kind: "all" } | { kind: "skus"; skus: string[] } | { kind: "categories"; categories: string[] };
export type PromoEffect =
  | { type: "percent"; bps: number; target: PromoTarget }
  | { type: "fixed"; amountMinor: number; target: PromoTarget }
  | { type: "bogo"; buyQty: number; getQty: number; getBps: number; target: PromoTarget };
/** What an admin supplies for a promotion. The server owns the id. */
export interface PromotionBody {
  name: string;
  code?: string;
  priority: number;
  startsAt?: string;
  endsAt?: string;
  exclusive?: boolean;
  group?: string;
  maxUses?: number;
  maxUsesPerCustomer?: number;
  minSubtotalMinor?: number;
  effect: PromoEffect;
}
export type PromotionStatus = "live" | "paused" | "scheduled" | "ended" | "used_up";
export interface PromotionView extends PromotionBody {
  id: string;
  enabled: boolean;
  status: PromotionStatus;
  liveUses: number;
  orders: number;
  discountGiven: Money;
}

export type NotificationLevel = "critical" | "warning" | "info";
export interface NotificationItem {
  key: string;
  type: "stock" | "shipping" | "purchasing" | "promotion" | "books";
  level: NotificationLevel;
  title: string;
  detail: string;
  href: string;
}
export interface NotificationList {
  items: NotificationItem[];
  dismissed: number;
  counts: Record<NotificationLevel, number>;
  generatedAt: string;
}

export interface AuditEntryView {
  seq: number;
  at: string;
  actor: { id: string; email: string; role: string };
  action: string;
  subject: { type: string; id: string };
  summary: string;
  details: Record<string, unknown>;
}
export interface AuditList {
  entries: AuditEntryView[];
  total: number;
  limit: number;
  offset: number;
  actions: string[];
}
