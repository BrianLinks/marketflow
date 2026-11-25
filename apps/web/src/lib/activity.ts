/** The groups the Activity page can filter by: a label, and the action prefix the server matches. */
export const ACTION_GROUPS = [
  { label: "Prices", prefix: "price." },
  { label: "Products", prefix: "product." },
  { label: "Promotions", prefix: "promotion." },
  { label: "Pricing rules", prefix: "pricing." },
  { label: "Orders", prefix: "order." },
  { label: "Stock", prefix: "stock." },
  { label: "Purchasing", prefix: "purchase." },
  { label: "Supplier messages", prefix: "supplier." },
  { label: "Accounts", prefix: "user." },
  { label: "Categories", prefix: "category." },
] as const;

const WORDS: Record<string, string> = {
  "price.change": "Price changed", "product.create": "Product added", "product.update": "Product shown or hidden", "category.create": "Category added",
  "promotion.create": "Promotion created", "promotion.update": "Promotion edited", "promotion.pause": "Promotion paused", "promotion.resume": "Promotion resumed", "promotion.delete": "Promotion deleted",
  "pricing.update": "Pricing rules updated", "order.ship": "Order shipped", "order.cancel": "Order cancelled", "order.return": "Return processed",
  "stock.receive": "Stock added", "purchase.create": "Purchase ordered", "purchase.receive": "Purchase received", "purchase.cancel": "Purchase cancelled",
  "supplier.message": "Supplier message drafted", "user.create": "Account created",
};

/** A plain label for an action name; an action this page has not heard of still reads sensibly. */
export function actionLabel(action: string): string {
  const known = WORDS[action];
  if (known) return known;
  const text = action.replace(/[._]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Where to look at what an entry was about, or null when there is no page for it. */
export function subjectHref(type: string, id: string): string | null {
  switch (type) {
    case "order": return `#/orders/${encodeURIComponent(id)}`;
    case "promotion": return "#/promotions";
    case "product":
    case "variant":
    case "category": return "#/products";
    case "purchase_order":
    case "outbox_message": return "#/inventory";
    default: return null;
  }
}

/** A day picked in a date box, as the start of that day, or (for "to") the start of the next, in UTC. */
export function dayBoundary(date: string, edge: "from" | "to"): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = new Date(Date.UTC(y, mo - 1, d));
  if (start.getUTCFullYear() !== y || start.getUTCMonth() !== mo - 1 || start.getUTCDate() !== d) return null;
  return new Date(Date.UTC(y, mo - 1, d + (edge === "to" ? 1 : 0))).toISOString();
}

/** One readable line per detail: `from: 10.00` becomes "from  10.00". Nested values are shown as compact JSON. */
export function detailLines(details: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(details).map(([k, v]) => [k, v === null ? "none" : typeof v === "object" ? JSON.stringify(v) : String(v)]);
}
