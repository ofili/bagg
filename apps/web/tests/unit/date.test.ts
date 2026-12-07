import { afterEach, describe, expect, it } from 'vitest';

import { formatDate, todayIso } from '@/lib/date';

describe('formatDate', () => {
  it('formats an ISO date without shifting it across time zones', () => {
    expect(formatDate('2026-11-04')).toBe('4 Nov 2026');
    expect(formatDate('2026-01-31')).toBe('31 Jan 2026');
    expect(formatDate('2026-12-25')).toBe('25 Dec 2026');
  });

  it('ignores a time part', () => {
    expect(formatDate('2026-03-09T23:59:59Z')).toBe('9 Mar 2026');
  });

  it('returns an empty string for missing values', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
  });

  it('returns anything that is not an ISO date unchanged', () => {
    expect(formatDate('next Friday')).toBe('next Friday');
    expect(formatDate('04/11/2026')).toBe('04/11/2026');
  });
});

describe('todayIso', () => {
  const original = process.env.TZ;

  afterEach(() => {
    process.env.TZ = original;
  });

  it('is the local calendar date, zero-padded', () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(todayIso(new Date(2026, 11, 31, 0, 1))).toBe('2026-12-31');
  });

  it('is the date in Lagos just after midnight, when UTC is still the day before', () => {
    process.env.TZ = 'Africa/Lagos'; // UTC+1

    const justAfterMidnightInLagos = new Date('2026-12-05T23:30:00Z');

    expect(todayIso(justAfterMidnightInLagos)).toBe('2026-12-06');
    // The old way of writing it, which put quotes and invoices a day early:
    expect(justAfterMidnightInLagos.toISOString().slice(0, 10)).toBe('2026-12-05');
  });
});
