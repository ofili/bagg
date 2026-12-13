import { daysBetweenIso } from '@/lib/recurring-schedule';

/** Statuses where nothing is owed or expected, so no due wording applies. */
const NO_DUE_WORDING = ['paid', 'draft', 'cancelled'];

/**
 * The short phrase under an invoice's due date: "due today", "due in 3 days",
 * "30 days overdue". Null when the invoice is settled, a draft or cancelled,
 * or has no due date.
 */
export function dueCaption(
  invoice: { status: string; due_date?: string | null },
  overdue: boolean,
  today: string,
): string | null {
  if (!invoice.due_date || NO_DUE_WORDING.includes(invoice.status)) return null;

  const days = daysBetweenIso(today, invoice.due_date);

  if (overdue) {
    if (days >= 0) return 'overdue';
    const late = -days;
    return `${late} ${late === 1 ? 'day' : 'days'} overdue`;
  }
  if (days === 0) return 'due today';
  if (days === 1) return 'due tomorrow';
  return days > 1 ? `due in ${days} days` : null;
}

/**
 * What is still owed, or null when nothing is collectable. Paid, draft and
 * cancelled invoices have no amount due; the table shows their total in its own
 * column instead.
 */
export function amountDue(invoice: {
  status: string;
  total_minor: number;
  amount_paid_minor?: number | null;
}): number | null {
  if (['paid', 'draft', 'cancelled'].includes(invoice.status)) return null;

  return Math.max(0, invoice.total_minor - (invoice.amount_paid_minor ?? 0));
}
