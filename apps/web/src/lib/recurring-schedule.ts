/**
 * Pure helpers for the recurring invoice detail page.
 *
 * The date maths mirrors apps/api/app/domains/recurring_invoices/calendar.py
 * (month-end clamping against the schedule's anchor day, same end rules), so
 * the "what happens next" list shows the dates the worker will really use.
 * Dates are plain YYYY-MM-DD strings and all arithmetic is done in UTC so the
 * result never depends on the browser's time zone.
 */

export type RecurringFrequency =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'yearly';

export interface ScheduleTiming {
  status: string;
  frequency: RecurringFrequency;
  interval: number;
  next_run_date: string;
  anchor_day: number;
  anchor_month: number;
  end_rule: 'never' | 'after_count' | 'on_date';
  end_after_count?: number | null;
  end_date?: string | null;
  generated_count: number;
}

export interface ScheduleMoneyInput {
  items: { quantity: number; unit_price_minor: number }[];
  discount_minor: number;
  tax_rate_percent: number;
  wht_rate_percent: number;
}

export interface OccurrenceMoneyInput {
  invoice_status: string;
  total_minor: number;
}

const DAY_MS = 86_400_000;

function parseIso(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

function toIso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDaysIso(iso: string, days: number): string {
  const { y, m, d } = parseIso(iso);
  const next = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return toIso(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** Whole days from `fromIso` to `toIso`. Negative when `toIso` is earlier. */
export function daysBetweenIso(fromIso: string, toIso_: string): number {
  const a = parseIso(fromIso);
  const b = parseIso(toIso_);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY_MS);
}

function addMonths(iso: string, months: number, anchorDay: number): string {
  const { y, m } = parseIso(iso);
  const absolute = y * 12 + (m - 1) + months;
  const year = Math.floor(absolute / 12);
  const month = (absolute % 12) + 1;
  return toIso(year, month, Math.min(anchorDay, daysInMonth(year, month)));
}

export function nextOccurrenceIso(
  current: string,
  frequency: RecurringFrequency,
  interval: number,
  anchorDay?: number | null,
  anchorMonth?: number | null,
): string {
  const { m, d, y } = parseIso(current);
  const day = anchorDay || d;
  const month = anchorMonth || m;

  switch (frequency) {
    case 'daily':
      return addDaysIso(current, interval);
    case 'weekly':
      return addDaysIso(current, interval * 7);
    case 'monthly':
      return addMonths(current, interval, day);
    case 'quarterly':
      return addMonths(current, interval * 3, day);
    case 'yearly': {
      const year = y + interval;
      return toIso(year, month, Math.min(day, daysInMonth(year, month)));
    }
  }
}

function hasEnded(s: ScheduleTiming, generated: number, runDate: string): boolean {
  if (s.end_rule === 'after_count') {
    return s.end_after_count != null && generated >= s.end_after_count;
  }
  if (s.end_rule === 'on_date') {
    return s.end_date != null && runDate > s.end_date;
  }
  return false;
}

/** The next invoice dates the schedule will produce, soonest first. Empty unless active. */
export function upcomingRunDates(s: ScheduleTiming, limit = 3): string[] {
  if (s.status !== 'active') return [];

  const dates: string[] = [];
  let runDate = s.next_run_date;
  let generated = s.generated_count;

  while (dates.length < limit && !hasEnded(s, generated, runDate)) {
    dates.push(runDate);
    runDate = nextOccurrenceIso(runDate, s.frequency, s.interval, s.anchor_day, s.anchor_month);
    generated += 1;
  }

  return dates;
}

const UNIT: Record<RecurringFrequency, [string, string]> = {
  daily: ['day', 'days'],
  weekly: ['week', 'weeks'],
  monthly: ['month', 'months'],
  quarterly: ['quarter', 'quarters'],
  yearly: ['year', 'years'],
};

export function describeFrequency(frequency: RecurringFrequency, interval: number): string {
  const [one, many] = UNIT[frequency];
  return interval === 1 ? `Every ${one}` : `Every ${interval} ${many}`;
}

/** "today", "tomorrow", "in 24 days", "yesterday", "3 days ago". */
export function relativeDays(fromIso: string, toIso_: string): string {
  const diff = daysBetweenIso(fromIso, toIso_);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  return diff > 0 ? `in ${diff} days` : `${Math.abs(diff)} days ago`;
}

/** What one invoice from this schedule comes to, same rounding as the invoice itself. */
export function scheduleTotals(s: ScheduleMoneyInput) {
  const subtotalMinor = s.items.reduce((sum, i) => sum + i.quantity * i.unit_price_minor, 0);
  const discountedMinor = Math.max(0, subtotalMinor - s.discount_minor);
  const taxMinor = Math.round((discountedMinor * s.tax_rate_percent) / 100);
  const whtMinor = Math.round((discountedMinor * s.wht_rate_percent) / 100);
  const netPayableMinor = Math.max(0, discountedMinor + taxMinor - whtMinor);

  return { subtotalMinor, taxMinor, whtMinor, netPayableMinor };
}

/**
 * Money across the invoices a schedule has produced. Drafts and cancelled
 * invoices were never billed. Only fully paid invoices count as paid: the
 * occurrences list does not carry part-payment amounts, so a partly paid
 * invoice stays in "not yet paid" at its full total.
 */
export function summarizeOccurrences(occurrences: OccurrenceMoneyInput[]) {
  let invoicedMinor = 0;
  let paidMinor = 0;

  for (const occ of occurrences) {
    if (occ.invoice_status === 'draft' || occ.invoice_status === 'cancelled') continue;
    invoicedMinor += occ.total_minor;
    if (occ.invoice_status === 'paid') paidMinor += occ.total_minor;
  }

  return { invoicedMinor, paidMinor, unpaidMinor: invoicedMinor - paidMinor };
}

/**
 * What "create next invoice now" will do, for the confirmation dialog.
 * `autoIssueOn` is set when Bagg will issue the draft itself: an auto-issue
 * schedule whose invoice date is today or still ahead.
 */
export function createNextPreview(
  s: Pick<ScheduleTiming, 'frequency' | 'interval' | 'next_run_date' | 'anchor_day' | 'anchor_month'> & {
    issue_mode: string;
  },
  today: string,
) {
  const following = nextOccurrenceIso(s.next_run_date, s.frequency, s.interval, s.anchor_day, s.anchor_month);

  return {
    periodStart: s.next_run_date,
    periodEnd: addDaysIso(following, -1),
    following,
    autoIssueOn: s.issue_mode === 'auto_issue' && s.next_run_date >= today ? s.next_run_date : null,
  };
}

/**
 * What resuming a paused schedule does, mirroring the API: every date that has
 * already passed is skipped (never billed late), and the schedule ends on
 * resume if that leaves it with nothing to create.
 */
export function resumePreview(s: ScheduleTiming, today: string) {
  let next = s.next_run_date;
  const skipped: string[] = [];

  while (next < today && skipped.length < 5_000) {
    skipped.push(next);
    next = nextOccurrenceIso(next, s.frequency, s.interval, s.anchor_day, s.anchor_month);
  }

  return {
    nextRunDate: next,
    skippedCount: skipped.length,
    skippedDates: skipped.slice(0, 3),
    endsOnResume: hasEnded(s, s.generated_count, next),
  };
}
