export type ParsedMoney = { ok: true; minor: number } | { ok: false; reason: string };

const MAX_MINOR = 1_000_000_000; // what the server accepts: 10,000,000.00

/**
 * Turns what a person types ("12", "12.5", "12.50") into whole cents, without ever going through floating
 * point. Anything else (commas, signs, three decimals, letters, blank) is refused with a reason.
 */
export function parseMoneyInput(text: string): ParsedMoney {
  const t = text.trim();
  if (t === "") return { ok: false, reason: "Enter a price" };
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(t)) return { ok: false, reason: "Use digits with up to 2 decimals, like 12.50" };
  const [whole = "0", frac = ""] = t.split(".");
  const minor = Number(whole) * 100 + Number(`${frac}00`.slice(0, 2));
  if (minor > MAX_MINOR) return { ok: false, reason: "That is more than the maximum price" };
  return { ok: true, minor };
}

/** Cents back into the plain text a price box would hold ("1250" becomes "12.50"). */
export const minorToInput = (minor: number): string => `${Math.trunc(minor / 100)}.${String(Math.abs(minor % 100)).padStart(2, "0")}`;
