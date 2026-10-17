/** Money as integer minor units (e.g. cents). Never uses floating point. */
export interface Money {
  readonly amount: number;
  readonly currency: string;
}

export class MoneyError extends Error {}

export function money(amount: number, currency: string): Money {
  if (!Number.isSafeInteger(amount)) {
    throw new MoneyError(`amount must be a safe integer of minor units, got ${amount}`);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new MoneyError(`currency must be a 3-letter uppercase code, got ${currency}`);
  }
  return Object.freeze({ amount, currency });
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

function fromBig(value: bigint, currency: string): Money {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyError("result exceeds safe integer range");
  }
  return money(Number(value), currency);
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return fromBig(BigInt(a.amount) + BigInt(b.amount), a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return fromBig(BigInt(a.amount) - BigInt(b.amount), a.currency);
}

export function negate(a: Money): Money {
  return money(a.amount === 0 ? 0 : -a.amount, a.currency);
}

/** Integer division of n by d (d > 0), rounding half to even. */
export function roundHalfEvenDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new MoneyError("denominator must be positive");
  let q = n / d; // truncates toward zero
  const r = n % d;
  if (r === 0n) return q;
  const twice = (r < 0n ? -r : r) * 2n;
  const away = n < 0n ? -1n : 1n;
  if (twice > d || (twice === d && q % 2n !== 0n)) q += away;
  return q;
}

/** Multiply by the exact ratio num/den (e.g. a tax rate of 16/100), rounding half to even. */
export function multiplyRatio(a: Money, num: number, den: number): Money {
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den)) {
    throw new MoneyError("ratio parts must be safe integers");
  }
  return fromBig(roundHalfEvenDiv(BigInt(a.amount) * BigInt(num), BigInt(den)), a.currency);
}

/**
 * Split an amount by non-negative integer weights using largest-remainder.
 * Parts always sum exactly to the total. Ties go to the earlier index.
 */
export function allocate(total: Money, weights: readonly number[]): Money[] {
  if (weights.length === 0) throw new MoneyError("weights must not be empty");
  if (!weights.every((w) => Number.isSafeInteger(w) && w >= 0)) {
    throw new MoneyError("weights must be non-negative safe integers");
  }
  const sum = weights.reduce((s, w) => s + BigInt(w), 0n);
  if (sum === 0n) throw new MoneyError("weights must not all be zero");

  const amount = BigInt(total.amount);
  const sign = amount < 0n ? -1n : 1n;
  const abs = amount * sign;

  const shares = weights.map((w) => (abs * BigInt(w)) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (abs * BigInt(w)) % sum }));
  let leftover = abs - shares.reduce((s, x) => s + x, 0n);

  remainders.sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
  for (const { i } of remainders) {
    if (leftover === 0n) break;
    shares[i] = (shares[i] ?? 0n) + 1n;
    leftover -= 1n;
  }
  return shares.map((s) => fromBig(s * sign, total.currency));
}
