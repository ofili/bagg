import { describe, expect, it } from 'vitest';

import { documentStatus } from '@/lib/document-status';

// Local noon, so "today" is unambiguous in any time zone the tests run in.
const NOW = new Date(2026, 10, 30, 12, 0, 0); // 30 Nov 2026

const status = (over: Parameters<typeof documentStatus>[0]) => documentStatus({ now: NOW, ...over });

describe('documentStatus: settled and terminal states', () => {
  it.each([
    ['paid', { status: 'paid', label: 'paid' }],
    ['draft', { status: 'draft', label: 'draft' }],
    ['payment_claimed', { status: 'awaiting', label: 'needs review' }],
    ['processing', { status: 'pending', label: 'processing' }],
    ['cancelled', { status: 'void', label: 'cancelled' }],
    ['declined', { status: 'void', label: 'declined' }],
    ['expired', { status: 'void', label: 'expired' }],
    ['accepted', { status: 'accepted', label: 'accepted' }],
    ['converted', { status: 'accepted', label: 'turned into invoice' }],
  ])('%s', (raw, expected) => {
    expect(status({ status: raw, dueDate: '2026-01-01' })).toEqual(expected);
  });

  it('is case-insensitive', () => {
    expect(status({ status: 'PAID' })).toEqual({ status: 'paid', label: 'paid' });
  });

  it('treats a missing status as a draft', () => {
    expect(status({})).toEqual({ status: 'draft', label: 'draft' });
    expect(status({ status: null })).toEqual({ status: 'draft', label: 'draft' });
  });

  it('shows an unknown status as readable text instead of failing', () => {
    expect(status({ status: 'review_requested' })).toEqual({ status: 'draft', label: 'review requested' });
  });
});

describe('documentStatus: open invoices answer "what do I need to know now?"', () => {
  it.each(['issued', 'sent', 'viewed'])('%s and far from due is calm', (raw) => {
    const result = status({ status: raw, dueDate: '2026-12-25', remainingMinor: 5000 });
    expect(result.status).toBe('upcoming');
    expect(result.label).toBe(raw === 'issued' ? 'sent' : raw);
  });

  it('counts down the final week', () => {
    expect(status({ status: 'sent', dueDate: '2026-12-07', remainingMinor: 1 })).toEqual({
      status: 'due-soon',
      label: 'due in 7 days',
    });
    expect(status({ status: 'sent', dueDate: '2026-12-08', remainingMinor: 1 }).status).toBe('upcoming');
    expect(status({ status: 'sent', dueDate: '2026-12-01', remainingMinor: 1 }).label).toBe('due in 1 day');
  });

  it('says "due today" on the due date', () => {
    expect(status({ status: 'sent', dueDate: '2026-11-30', remainingMinor: 1 })).toEqual({
      status: 'due-soon',
      label: 'due today',
    });
  });

  it('turns late the day after, with a singular and plural label', () => {
    expect(status({ status: 'sent', dueDate: '2026-11-29', remainingMinor: 1 })).toEqual({
      status: 'late',
      label: '1 day late',
    });
    expect(status({ status: 'viewed', dueDate: '2026-11-20', remainingMinor: 1 })).toEqual({
      status: 'late',
      label: '10 days late',
    });
  });

  it('shows an open invoice with nothing left to pay as paid, even if the stored status lags', () => {
    expect(status({ status: 'sent', dueDate: '2026-11-01', remainingMinor: 0 })).toEqual({
      status: 'paid',
      label: 'paid',
    });
  });

  it('falls back to the total when no remaining balance is given', () => {
    expect(status({ status: 'sent', dueDate: '2026-12-25', totalMinor: 0 }).status).toBe('paid');
    expect(status({ status: 'sent', dueDate: '2026-12-25', totalMinor: 100 }).status).toBe('upcoming');
  });

  it('copes with a missing or malformed due date', () => {
    expect(status({ status: 'sent', remainingMinor: 1 }).status).toBe('upcoming');
    expect(status({ status: 'sent', dueDate: 'soon', remainingMinor: 1 }).status).toBe('upcoming');
    expect(status({ status: 'overdue' })).toEqual({ status: 'late', label: 'late' });
  });

  it('uses the due date to describe an invoice the server already marked overdue', () => {
    expect(status({ status: 'overdue', dueDate: '2026-11-27' })).toEqual({ status: 'late', label: '3 days late' });
  });
});

describe('documentStatus: part-paid invoices keep their urgency', () => {
  it('is late, due soon or simply part paid', () => {
    expect(status({ status: 'partially_paid', dueDate: '2026-11-25' })).toEqual({
      status: 'late',
      label: 'part paid · 5 days late',
    });
    expect(status({ status: 'partially_paid', dueDate: '2026-11-30' })).toEqual({
      status: 'due-soon',
      label: 'part paid · due today',
    });
    expect(status({ status: 'partially_paid', dueDate: '2026-12-02' })).toEqual({
      status: 'due-soon',
      label: 'part paid · due in 2 days',
    });
    expect(status({ status: 'partially_paid', dueDate: '2026-12-31' })).toEqual({
      status: 'pending',
      label: 'part paid',
    });
  });
});
