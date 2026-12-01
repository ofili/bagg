import { describe, expect, it } from 'vitest';

import { cleanAmount, percentOfMinor, toMinor } from '@/lib/amount';

describe('cleanAmount', () => {
  it('keeps digits and one decimal point', () => {
    expect(cleanAmount('250.50', '')).toBe('250.50');
    expect(cleanAmount('.5', '')).toBe('.5');
    expect(cleanAmount('5.', '')).toBe('5.');
    expect(cleanAmount('', 'x')).toBe('');
  });

  it('drops thousands separators, so pasted "250,000" works', () => {
    expect(cleanAmount('250,000', '')).toBe('250000');
    expect(cleanAmount('1,234,567.89', '')).toBe('1234567.89');
  });

  it.each(['abc', '12a', '-5', '+5', '1e5', '1.2.3', '1..2', ' 5', '₦500'])(
    'rejects %j and keeps the previous value',
    (raw) => {
      expect(cleanAmount(raw, '42')).toBe('42');
    },
  );
});

describe('toMinor', () => {
  it('converts major units to minor units', () => {
    expect(toMinor('250.50')).toBe(25050);
    expect(toMinor('1')).toBe(100);
    expect(toMinor('0.01')).toBe(1);
    expect(toMinor('1000000')).toBe(100_000_000);
  });

  it('treats blank and non-numeric input as zero', () => {
    expect(toMinor('')).toBe(0);
    expect(toMinor('abc')).toBe(0);
    expect(toMinor('.')).toBe(0);
  });

  it('is exact for every amount a person can type with two decimals', () => {
    // Floating point makes some of these land a hair under the cent, which
    // is why the result is rounded. Check them all, up to 1,000.00.
    for (let cents = 0; cents <= 100_000; cents += 1) {
      const typed = (cents / 100).toFixed(2);
      expect(toMinor(typed), `typed ${typed}`).toBe(cents);
    }
  });
});

describe('percentOfMinor', () => {
  it('rounds half up, like the server (Decimal ROUND_HALF_UP)', () => {
    expect(percentOfMinor(50, 1)).toBe(1); // 0.5 -> 1
    expect(percentOfMinor(150, 1)).toBe(2); // 1.5 -> 2
    expect(percentOfMinor(250, 1)).toBe(3); // 2.5 -> 3
    expect(percentOfMinor(49, 1)).toBe(0); // 0.49 -> 0
    expect(percentOfMinor(10, 5)).toBe(1); // 0.5 -> 1
  });

  it('gets 7.25% right where the naive float formula does not', () => {
    // 200 kobo at 7.25% is 14.5, so it rounds up to 15.
    expect(Math.round(200 * (7.25 / 100))).toBe(14); // the bug this helper replaces
    expect(percentOfMinor(200, 7.25)).toBe(15);
    expect(percentOfMinor(3000, 7.25)).toBe(218); // 217.5
  });

  it('handles typical Nigerian rates on realistic amounts', () => {
    expect(percentOfMinor(100_000_000, 7.5)).toBe(7_500_000); // 7.5% VAT on ₦1,000,000
    expect(percentOfMinor(123_456_700, 7.5)).toBe(9_259_253); // 9,259,252.5 -> up
    expect(percentOfMinor(100_000_000, 5)).toBe(5_000_000); // 5% WHT
    expect(percentOfMinor(100_000_000, 100)).toBe(100_000_000);
  });

  it('stays exact on amounts too large for floating point to multiply safely', () => {
    // 9e15 minor units * 7.5% would exceed Number.MAX_SAFE_INTEGER as a product.
    expect(percentOfMinor(9_000_000_000_000_000, 10)).toBe(900_000_000_000_000);
  });

  it('returns 0 for zero, negative and non-numeric input', () => {
    expect(percentOfMinor(0, 7.5)).toBe(0);
    expect(percentOfMinor(1000, 0)).toBe(0);
    expect(percentOfMinor(-1000, 7.5)).toBe(0);
    expect(percentOfMinor(1000, -7.5)).toBe(0);
    expect(percentOfMinor(Number.NaN, 7.5)).toBe(0);
    expect(percentOfMinor(1000, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('agrees with independent exact integer maths across common rates', () => {
    // Independent reference: percent in hundredths, half-up by integer division.
    const rates = [0.25, 0.5, 1, 1.5, 2.5, 5, 7.25, 7.5, 10, 12.5, 15];

    for (const rate of rates) {
      const hundredths = BigInt(Math.round(rate * 100));
      for (let minor = 0; minor <= 40_000; minor += 1) {
        const expected = Number((BigInt(minor) * hundredths * 2n + 10_000n) / 20_000n);
        const actual = percentOfMinor(minor, rate);
        if (actual !== expected) {
          throw new Error(`${minor} at ${rate}%: expected ${expected}, got ${actual}`);
        }
      }
    }
  });
});
