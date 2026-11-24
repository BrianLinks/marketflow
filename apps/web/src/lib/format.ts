import type { Money } from "../api/types.js";

const cache = new Map<string, Intl.NumberFormat>();
function formatter(currency: string, decimals: 0 | 2): Intl.NumberFormat {
  const k = `${currency}:${decimals}`;
  let f = cache.get(k);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    cache.set(k, f);
  }
  return f;
}

/** "$1,234.50". Amounts are whole minor units (cents), so there is no rounding of money here. */
export function formatMoney(m: Money, decimals: 0 | 2 = 2): string {
  return formatter(m.currency, decimals).format(m.amount / 100);
}

/** Big headline numbers drop the cents ("$94,521"); small ones keep them. */
export function formatMoneyAuto(m: Money): string {
  return formatMoney(m, Math.abs(m.amount) >= 100_000 ? 0 : 2);
}

export const formatInt = (n: number): string => new Intl.NumberFormat("en-US").format(n);
export const formatPct = (n: number | null): string => (n === null ? "—" : `${n.toFixed(1)}%`);

export type Tone = "up" | "down" | "flat" | "none";
/** A change versus the previous period, e.g. "+6.4%". No previous figure to compare with gives no badge. */
export function formatDelta(pct: number | null): { text: string; tone: Tone } {
  if (pct === null) return { text: "", tone: "none" };
  if (pct === 0) return { text: "0.0%", tone: "flat" };
  const size = Math.abs(pct);
  // Past 1,000% the decimals mean nothing, so show a whole, comma-separated number.
  const body = size >= 1000 ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(size) : size.toFixed(1);
  return { text: `${pct > 0 ? "+" : "−"}${body}%`, tone: pct > 0 ? "up" : "down" };
}

/** Axis labels: 1,500 becomes "1.5K". */
export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${+(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function relativeTime(iso: string, now: Date = new Date()): string {
  const s = Math.round((now.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

export const formatDate = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const formatDateTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** Rows of cells as CSV. Cells containing commas, quotes or line breaks are quoted; text that starts like a formula is defused. */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number>>): string {
  const cell = (v: string | number): string => {
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stops a spreadsheet running it as a formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
