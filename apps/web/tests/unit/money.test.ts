import { describe, expect, it } from 'vitest';

import { CURRENCIES, currencyDecimals, formatCompactMoney, formatCompactNumber, formatMoney } from '@/lib/money';

describe('formatMoney', () => {
  it('formats each supported currency with its own symbol and grouping', () => {
    expect(formatMoney(15_000_000, 'NGN')).toBe('₦150,000.00');
    expect(formatMoney(123_456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(99, 'GBP')).toBe('£0.99');
    expect(formatMoney(250_000, 'GHS')).toBe('GH₵2,500.00');
    expect(formatMoney(100_000, 'KES')).toBe('KSh1,000.00');
  });

  it('follows each currency\'s own locale for separators', () => {
    // South African rand groups with a space and uses a decimal comma.
    expect(formatMoney(100_000, 'ZAR')).toMatch(/^R1[\s\u00a0\u202f]000,00$/);
    // Euro follows German conventions: dot for thousands, comma for decimals.
    expect(formatMoney(123_456, 'EUR')).toBe('€1.234,56');
  });

  it('shows whole naira in lists and full kobo on documents', () => {
    expect(formatMoney(15_050, 'NGN', 'list')).toBe('₦151'); // rounds 150.50
    expect(formatMoney(15_050, 'NGN', 'document')).toBe('₦150.50');
    expect(formatMoney(15_050, 'USD', 'list')).toBe('$150.50'); // only naira drops decimals
  });

  it('reads minor units: 1 kobo is not 1 naira', () => {
    expect(formatMoney(1, 'NGN')).toBe('₦0.01');
    expect(formatMoney(100, 'NGN')).toBe('₦1.00');
  });

  it('falls back to naira for an unknown currency instead of showing "undefined"', () => {
    expect(formatMoney(100, 'XYZ')).toBe('₦1.00');
    expect(formatMoney(100)).toBe('₦1.00');
  });

  it('treats zero and non-numeric amounts as zero', () => {
    expect(formatMoney(0, 'NGN')).toBe('₦0.00');
    expect(formatMoney(Number.NaN, 'NGN')).toBe('₦0.00');
  });

  it('handles very large balances', () => {
    expect(formatMoney(1_000_000_000_000, 'NGN')).toBe('₦10,000,000,000.00');
  });
});

describe('currency table', () => {
  it('uses 100 minor units everywhere, which the shared toMinor helper assumes', () => {
    for (const currency of Object.values(CURRENCIES)) {
      expect(currency.factor, currency.code).toBe(100);
      expect(currency.decimals, currency.code).toBe(2);
    }
  });

  it('only drops decimals for naira lists', () => {
    expect(currencyDecimals('NGN', 'list')).toBe(0);
    expect(currencyDecimals('NGN', 'document')).toBe(2);
    expect(currencyDecimals('USD', 'list')).toBe(2);
  });
});

describe('compact formatting', () => {
  it('abbreviates thousands, millions and billions', () => {
    expect(formatCompactNumber(999, 'en-NG')).toBe('999');
    expect(formatCompactNumber(1_500, 'en-NG')).toBe('1.5K');
    expect(formatCompactNumber(2_500_000, 'en-NG')).toBe('2.5M');
    expect(formatCompactNumber(3_000_000_000, 'en-NG')).toBe('3B');
  });

  it('handles negatives the same way', () => {
    expect(formatCompactNumber(-2_500_000, 'en-NG')).toBe('-2.5M');
  });

  it('formats compact money from minor units', () => {
    expect(formatCompactMoney(250_000_000, 'NGN')).toBe('₦2.5M');
    expect(formatCompactMoney(0, 'USD')).toBe('$0');
  });
});
