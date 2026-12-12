import { describe, expect, it } from 'vitest';

import { amountDue, dueCaption } from '@/lib/invoice-display';

const TODAY = '2026-12-08';

describe('dueCaption', () => {
  const open = { status: 'sent', due_date: '2026-12-08' };

  it('says how soon an open invoice is due', () => {
    expect(dueCaption(open, false, TODAY)).toBe('due today');
    expect(dueCaption({ ...open, due_date: '2026-12-09' }, false, TODAY)).toBe('due tomorrow');
    expect(dueCaption({ ...open, due_date: '2026-12-15' }, false, TODAY)).toBe('due in 7 days');
  });

  it('counts overdue days, in the singular too', () => {
    expect(dueCaption({ ...open, due_date: '2026-11-08' }, true, TODAY)).toBe('30 days overdue');
    expect(dueCaption({ ...open, due_date: '2026-12-07' }, true, TODAY)).toBe('1 day overdue');
  });

  it('trusts the server when it says overdue but the dates disagree', () => {
    expect(dueCaption(open, true, TODAY)).toBe('overdue');
  });

  it.each(['paid', 'draft', 'cancelled'])('has nothing to say for a %s invoice or a missing date', (status) => {
    expect(dueCaption({ status, due_date: '2026-11-08' }, false, TODAY)).toBeNull();
    expect(dueCaption({ status: 'sent', due_date: null }, false, TODAY)).toBeNull();
  });
});

describe('amountDue', () => {
  it('leads with what is left, keeping the total for the line under it', () => {
    expect(amountDue({ status: 'sent', total_minor: 150, amount_paid_minor: 50 })).toEqual({
      kind: 'owed',
      leadMinor: 100,
      ofMinor: 150,
    });
    expect(amountDue({ status: 'overdue', total_minor: 150, amount_paid_minor: null })).toEqual({
      kind: 'owed',
      leadMinor: 150,
      ofMinor: 150,
    });
  });

  it('never goes negative when an invoice is overpaid', () => {
    expect(amountDue({ status: 'partially_paid', total_minor: 100, amount_paid_minor: 120 })).toMatchObject({
      kind: 'owed',
      leadMinor: 0,
    });
  });

  it('shows a settled, draft or cancelled invoice by its total', () => {
    for (const kind of ['paid', 'draft', 'cancelled'] as const) {
      expect(amountDue({ status: kind, total_minor: 150, amount_paid_minor: 50 })).toEqual({
        kind,
        leadMinor: 150,
      });
    }
  });
});
