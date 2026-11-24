export const DAY_MS = 24 * 60 * 60 * 1000;

/** All dashboard days and months are UTC, so the same instant is always on the same day for everyone. */
export const startOfDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
export const startOfMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
export const addMonths = (monthStart: Date, n: number): Date => new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + n, 1));
export const daysInMonth = (monthStart: Date): number => Math.round((addMonths(monthStart, 1).getTime() - monthStart.getTime()) / DAY_MS);
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
export const monthKey = (d: Date): string => d.toISOString().slice(0, 7);

/** Strictly "YYYY-MM" (years 2000-2100). Returns the first instant of that month, or null if it is not a real month. */
export function parseMonth(text: string): Date | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 2000 || year > 2100) return null;
  return new Date(Date.UTC(year, Number(m[2]) - 1, 1));
}
