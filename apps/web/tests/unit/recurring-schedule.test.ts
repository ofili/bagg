import { describe, expect, it } from 'vitest';

import {
  addDaysIso,
  createNextPreview,
  daysBetweenIso,
  describeFrequency,
  nextOccurrenceIso,
  relativeDays,
  resumePreview,
  scheduleTotals,
  summarizeOccurrences,
  upcomingRunDates,
  type ScheduleTiming,
} from '@/lib/recurring-schedule';

const base: ScheduleTiming = {
  status: 'active',
  frequency: 'monthly',
  interval: 1,
  next_run_date: '2027-01-01',
  anchor_day: 1,
  anchor_month: 1,
  end_rule: 'never',
  end_after_count: null,
  end_date: null,
  generated_count: 0,
};

describe('nextOccurrenceIso', () => {
  it('keeps the anchor day through short months', () => {
    expect(nextOccurrenceIso('2027-01-31', 'monthly', 1, 31)).toBe('2027-02-28');
    expect(nextOccurrenceIso('2027-02-28', 'monthly', 1, 31)).toBe('2027-03-31');
  });

  it('steps weekly, daily and quarterly', () => {
    expect(nextOccurrenceIso('2027-01-01', 'weekly', 2)).toBe('2027-01-15');
    expect(nextOccurrenceIso('2027-12-30', 'daily', 3)).toBe('2028-01-02');
    expect(nextOccurrenceIso('2027-11-15', 'quarterly', 1, 15)).toBe('2028-02-15');
  });

  it('handles a leap-day anniversary', () => {
    expect(nextOccurrenceIso('2028-02-29', 'yearly', 1, 29, 2)).toBe('2029-02-28');
    expect(nextOccurrenceIso('2031-02-28', 'yearly', 1, 29, 2)).toBe('2032-02-29');
  });
});

describe('upcomingRunDates', () => {
  it('lists the next runs for an open-ended schedule', () => {
    expect(upcomingRunDates(base)).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
  });

  it('stops once an after_count schedule has no runs left', () => {
    const s = { ...base, end_rule: 'after_count' as const, end_after_count: 5, generated_count: 3 };
    expect(upcomingRunDates(s)).toEqual(['2027-01-01', '2027-02-01']);
    expect(upcomingRunDates({ ...s, generated_count: 5 })).toEqual([]);
  });

  it('stops after an on_date end date', () => {
    const s = { ...base, end_rule: 'on_date' as const, end_date: '2027-02-15' };
    expect(upcomingRunDates(s)).toEqual(['2027-01-01', '2027-02-01']);
  });

  it('shows nothing for paused, cancelled or completed schedules', () => {
    for (const status of ['paused', 'cancelled', 'completed']) {
      expect(upcomingRunDates({ ...base, status })).toEqual([]);
    }
  });
});

describe('date helpers', () => {
  it('adds and measures days across month and year ends', () => {
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2027-01-01', -3)).toBe('2026-12-29');
    expect(daysBetweenIso('2026-12-08', '2027-01-01')).toBe(24);
  });

  it('words relative days', () => {
    expect(relativeDays('2026-12-08', '2026-12-08')).toBe('today');
    expect(relativeDays('2026-12-08', '2026-12-09')).toBe('tomorrow');
    expect(relativeDays('2026-12-08', '2027-01-01')).toBe('in 24 days');
    expect(relativeDays('2026-12-08', '2026-12-05')).toBe('3 days ago');
  });

  it('describes frequency', () => {
    expect(describeFrequency('monthly', 1)).toBe('Every month');
    expect(describeFrequency('weekly', 2)).toBe('Every 2 weeks');
    expect(describeFrequency('quarterly', 1)).toBe('Every quarter');
  });
});

describe('money', () => {
  it('works out the net payable with discount, tax and withholding tax', () => {
    const totals = scheduleTotals({
      items: [{ quantity: 2, unit_price_minor: 500_000 }],
      discount_minor: 100_000,
      tax_rate_percent: 7.5,
      wht_rate_percent: 5,
    });

    expect(totals.subtotalMinor).toBe(1_000_000);
    expect(totals.taxMinor).toBe(67_500);
    expect(totals.whtMinor).toBe(45_000);
    expect(totals.netPayableMinor).toBe(922_500);
  });

  it('ignores drafts and cancelled invoices and counts only fully paid ones as paid', () => {
    const summary = summarizeOccurrences([
      { invoice_status: 'paid', total_minor: 100 },
      { invoice_status: 'sent', total_minor: 100 },
      { invoice_status: 'partially_paid', total_minor: 100 },
      { invoice_status: 'draft', total_minor: 100 },
      { invoice_status: 'cancelled', total_minor: 100 },
    ]);

    expect(summary).toEqual({ invoicedMinor: 300, paidMinor: 100, unpaidMinor: 200 });
  });
});

describe('createNextPreview', () => {
  const s = { ...base, issue_mode: 'draft' };

  it('works out the period, the date after it, and who issues it', () => {
    expect(createNextPreview(s, '2026-12-08')).toEqual({
      periodStart: '2027-01-01',
      periodEnd: '2027-01-31',
      following: '2027-02-01',
      autoIssueOn: null,
    });
  });

  it('auto-issues only when the invoice date is today or ahead', () => {
    const auto = { ...s, issue_mode: 'auto_issue' };
    expect(createNextPreview(auto, '2026-12-08').autoIssueOn).toBe('2027-01-01');
    expect(createNextPreview(auto, '2027-01-01').autoIssueOn).toBe('2027-01-01');
    expect(createNextPreview(auto, '2027-01-02').autoIssueOn).toBeNull();
  });
});

describe('resumePreview', () => {
  it('skips every date that has already passed and never bills them late', () => {
    const result = resumePreview({ ...base, next_run_date: '2026-10-01' }, '2026-12-08');

    expect(result.nextRunDate).toBe('2027-01-01');
    expect(result.skippedCount).toBe(3);
    expect(result.skippedDates).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
    expect(result.endsOnResume).toBe(false);
  });

  it('skips nothing when the next date is still ahead', () => {
    expect(resumePreview(base, '2026-12-08')).toMatchObject({ nextRunDate: '2027-01-01', skippedCount: 0 });
  });

  it('ends the schedule on resume when skipping leaves nothing to create', () => {
    const s = { ...base, next_run_date: '2026-12-01', end_rule: 'on_date' as const, end_date: '2026-12-31' };
    expect(resumePreview(s, '2026-12-08').endsOnResume).toBe(true);
  });
});
