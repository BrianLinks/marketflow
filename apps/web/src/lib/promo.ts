import type { Money, PromoEffect, PromoTarget, PromotionBody, PromotionView } from "../api/types.js";
import { formatMoneyAuto } from "./format.js";
import { minorToInput, parseMoneyInput } from "./money-input.js";

const SKU = /^[A-Z0-9][A-Z0-9-]{1,31}$/;

/** "10" is 10%, "12.5" is 12.5%. Returns basis points (1000 for 10%), or null for anything else, 0 and above 100 included. */
export function parsePercentInput(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const [whole = "0", frac = ""] = t.split(".");
  const bps = Number(whole) * 100 + Number(`${frac}00`.slice(0, 2));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}
export const bpsToPercentInput = (bps: number): string => String(+(bps / 100).toFixed(2));

const realDate = (text: string): { y: number; m: number; d: number } | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === mo - 1 && check.getUTCDate() === d ? { y, m: mo, d } : null;
};

/**
 * A date picked in the form, as the instant the server stores (UTC). A promotion starts at the beginning of its first
 * day and, because the server's end time is exclusive, "ends on" a day means the start of the day after it.
 */
export function dateToIso(date: string, edge: "start" | "end"): string | null {
  const p = realDate(date);
  if (!p) return null;
  return new Date(Date.UTC(p.y, p.m - 1, p.d + (edge === "end" ? 1 : 0))).toISOString();
}
/** The reverse, for editing: the last day a promotion is on, not the instant after it. */
export function isoToDate(iso: string, edge: "start" | "end"): string {
  return new Date(Date.parse(iso) - (edge === "end" ? 1 : 0)).toISOString().slice(0, 10);
}

export interface PromoForm {
  name: string;
  code: string;
  kind: "percent" | "fixed" | "bogo";
  percent: string;
  fixed: string;
  buyQty: string;
  getQty: string;
  getPercent: string;
  target: "all" | "skus" | "categories";
  skus: string;
  categories: string[];
  minSubtotal: string;
  maxUses: string;
  maxPerCustomer: string;
  startsOn: string;
  endsOn: string;
  exclusive: boolean;
  group: string;
  priority: string;
}

export const blankForm = (): PromoForm => ({
  name: "", code: "", kind: "percent", percent: "", fixed: "", buyQty: "1", getQty: "1", getPercent: "100",
  target: "all", skus: "", categories: [], minSubtotal: "", maxUses: "", maxPerCustomer: "", startsOn: "", endsOn: "",
  exclusive: false, group: "", priority: "0",
});

const wholeNumber = (text: string, min: number, max = 1_000_000_000): number | null => (/^\d{1,10}$/.test(text.trim()) && Number(text) >= min && Number(text) <= max ? Number(text) : null);

export type Built = { ok: true; body: PromotionBody } | { ok: false; problems: string[] };

/** Turns what was typed into a request the server will accept, or explains every problem at once. */
export function buildPromotion(f: PromoForm): Built {
  const problems: string[] = [];
  const name = f.name.trim();
  if (!name) problems.push("Give the promotion a name.");
  else if (name.length > 100) problems.push("The name is too long (100 characters at most).");
  const code = f.code.trim();
  if (code.length > 32) problems.push("The code is too long (32 characters at most).");
  if (/\s/.test(code)) problems.push("A code cannot contain spaces.");

  let target: PromoTarget = { kind: "all" };
  if (f.target === "skus") {
    const skus = [...new Set(f.skus.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
    const bad = skus.filter((s) => !SKU.test(s));
    if (skus.length === 0) problems.push("List at least one SKU, separated by commas.");
    else if (bad.length) problems.push(`These do not look like SKUs: ${bad.join(", ")}.`);
    target = { kind: "skus", skus };
  } else if (f.target === "categories") {
    if (f.categories.length === 0) problems.push("Choose at least one category.");
    target = { kind: "categories", categories: f.categories };
  }

  let effect: PromoEffect = { type: "percent", bps: 1, target };
  if (f.kind === "percent") {
    const bps = parsePercentInput(f.percent);
    if (bps === null) problems.push("Enter the discount as a percentage above 0 and up to 100, like 10 or 12.5.");
    effect = { type: "percent", bps: bps ?? 1, target };
  } else if (f.kind === "fixed") {
    const m = parseMoneyInput(f.fixed);
    if (!m.ok || m.minor < 1) problems.push(m.ok ? "The amount off must be more than zero." : `Amount off: ${m.reason}.`);
    effect = { type: "fixed", amountMinor: m.ok ? m.minor : 1, target };
  } else {
    const buy = wholeNumber(f.buyQty, 1, 1000);
    const get = wholeNumber(f.getQty, 1, 1000);
    const bps = parsePercentInput(f.getPercent);
    if (buy === null) problems.push("How many must be bought: a whole number from 1.");
    if (get === null) problems.push("How many are discounted: a whole number from 1.");
    if (bps === null) problems.push("The discount on those: a percentage above 0 and up to 100 (100 means free).");
    effect = { type: "bogo", buyQty: buy ?? 1, getQty: get ?? 1, getBps: bps ?? 10_000, target };
  }

  const body: PromotionBody = { name, priority: 0, effect };
  if (code) body.code = code;
  const priority = /^-?\d{1,4}$/.test(f.priority.trim()) ? Number(f.priority) : null;
  if (priority === null || priority < -1000 || priority > 1000) problems.push("Priority is a whole number from -1000 to 1000.");
  else body.priority = priority;
  if (f.minSubtotal.trim()) {
    const m = parseMoneyInput(f.minSubtotal);
    if (!m.ok) problems.push(`Minimum spend: ${m.reason}.`);
    else body.minSubtotalMinor = m.minor;
  }
  for (const [text, label, field] of [[f.maxUses, "Total uses", "maxUses"], [f.maxPerCustomer, "Uses per customer", "maxUsesPerCustomer"]] as const) {
    if (!text.trim()) continue;
    const n = wholeNumber(text, 1);
    if (n === null) problems.push(`${label}: a whole number from 1, or leave it empty for no limit.`);
    else body[field] = n;
  }
  const starts = f.startsOn ? dateToIso(f.startsOn, "start") : undefined;
  const ends = f.endsOn ? dateToIso(f.endsOn, "end") : undefined;
  if (f.startsOn && !starts) problems.push("The first day is not a real date.");
  if (f.endsOn && !ends) problems.push("The last day is not a real date.");
  if (starts && ends && Date.parse(starts) >= Date.parse(ends)) problems.push("The last day cannot be before the first day.");
  if (starts) body.startsAt = starts;
  if (ends) body.endsAt = ends;
  if (f.exclusive) body.exclusive = true;
  if (f.group.trim()) body.group = f.group.trim().slice(0, 64);

  return problems.length ? { ok: false, problems } : { ok: true, body };
}

/** The form for editing an existing promotion. */
export function formFromPromotion(p: PromotionBody): PromoForm {
  const f = blankForm();
  f.name = p.name;
  f.code = p.code ?? "";
  f.priority = String(p.priority);
  f.exclusive = p.exclusive === true;
  f.group = p.group ?? "";
  if (p.minSubtotalMinor !== undefined) f.minSubtotal = minorToInput(p.minSubtotalMinor);
  if (p.maxUses !== undefined) f.maxUses = String(p.maxUses);
  if (p.maxUsesPerCustomer !== undefined) f.maxPerCustomer = String(p.maxUsesPerCustomer);
  if (p.startsAt) f.startsOn = isoToDate(p.startsAt, "start");
  if (p.endsAt) f.endsOn = isoToDate(p.endsAt, "end");
  const e = p.effect;
  f.kind = e.type;
  if (e.type === "percent") f.percent = bpsToPercentInput(e.bps);
  else if (e.type === "fixed") f.fixed = minorToInput(e.amountMinor);
  else {
    f.buyQty = String(e.buyQty);
    f.getQty = String(e.getQty);
    f.getPercent = bpsToPercentInput(e.getBps);
  }
  f.target = e.target.kind;
  if (e.target.kind === "skus") f.skus = e.target.skus.join(", ");
  if (e.target.kind === "categories") f.categories = [...e.target.categories];
  return f;
}

const pct = (bps: number) => `${bpsToPercentInput(bps)}%`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "10% off everything", "$5.00 off 3 items", "Buy 2, get 1 free on 1 category". */
export function describeOffer(e: PromoEffect, currency = "USD"): string {
  const t = e.target;
  const what = t.kind === "all" ? "everything" : t.kind === "skus" ? plural(t.skus.length, "item", "items") : plural(t.categories.length, "category", "categories");
  if (e.type === "percent") return `${pct(e.bps)} off ${what}`;
  if (e.type === "fixed") return `${formatMoneyAuto({ amount: e.amountMinor, currency } as Money)} off ${what}`;
  return `Buy ${e.buyQty}, get ${e.getQty} ${e.getBps === 10_000 ? "free" : `${pct(e.getBps)} off`} on ${what}`;
}

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** When a promotion is on, with the last day shown as people think of it (inclusive). */
export function describeWindow(p: Pick<PromotionView, "startsAt" | "endsAt">): string {
  const from = p.startsAt ? dayLabel(isoToDate(p.startsAt, "start")) : null;
  const to = p.endsAt ? dayLabel(isoToDate(p.endsAt, "end")) : null;
  if (from && to) return `${from} – ${to}`;
  if (from) return `From ${from}`;
  if (to) return `Until ${to}`;
  return "Always on";
}
