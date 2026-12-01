import { describe, expect, it } from 'vitest';

import { formatDate } from '@/lib/date';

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
