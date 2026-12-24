export type Currency = "cad" | "usd";

export function assertCents(n: number, label = "amount"): number {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be whole cents`);
  return n;
}

/** Rounds half away from zero, so taking an amount back mirrors giving it. */
export function percentOf(cents: number, bps: number): number {
  assertCents(cents);
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) throw new Error("a rate must be between 0% and 100%");
  return divideHalfUp(Math.abs(cents) * bps, 10000) * (cents < 0 ? -1 : 1) || 0;
}

export function divideHalfUp(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d <= 0) throw new Error("not a whole number of cents");
  return Math.floor((2 * n + d) / (2 * d));
}

/** Splits cents by whole weights. The parts always add up to the total: largest remainder first, ties to the first person. */
export function allocate(total: number, weights: readonly number[]): number[] {
  assertCents(total);
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) throw new Error("weights must be whole numbers, zero or more");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new Error("nothing to split by");
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const parts = weights.map((w) => Math.floor((abs * w) / sum));
  let left = abs - parts.reduce((a, b) => a + b, 0);
  const order = weights.map((w, i) => ({ i, r: (abs * w) % sum })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k += 1, left -= 1) parts[order[k].i] += 1;
  return parts.map((p) => p * sign || 0);
}
