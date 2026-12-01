/** Minor units per major unit (kobo per naira, cents per dollar). */
export const MINOR = 100;

/** Keeps digits and one decimal point. Commas are dropped, so "250,000" works. */
export function cleanAmount(raw: string, previous: string): string {
  const value = raw.replace(/,/g, '');
  return /^\d*\.?\d*$/.test(value) ? value : previous;
}

/** "250.50" becomes 25050. Anything that is not a number counts as 0. */
export function toMinor(text: string): number {
  return Math.round((parseFloat(text) || 0) * MINOR);
}

/**
 * `percent` of `baseMinor`, rounded half up to a whole minor unit, using
 * integer arithmetic only.
 *
 * Matches the server (app/core/money.py uses Decimal ROUND_HALF_UP). The
 * obvious `Math.round(base * (percent / 100))` is wrong for some rates:
 * 200 * (7.25 / 100) is 14.499999999999998 in floating point, so it rounds to
 * 14 while the server correctly rounds 14.5 up to 15. Percentages are read to
 * four decimal places. Zero, negative and non-finite input gives 0.
 */
export function percentOfMinor(baseMinor: number, percent: number): number {
  if (!Number.isFinite(baseMinor) || !Number.isFinite(percent)) return 0;
  if (baseMinor <= 0 || percent <= 0) return 0;

  const numerator = BigInt(Math.round(baseMinor)) * BigInt(Math.round(percent * 10_000));
  const denominator = 1_000_000n; // 100 (percent) * 10,000 (four decimal places)

  return Number((numerator * 2n + denominator) / (denominator * 2n));
}
