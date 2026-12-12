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

export type AmountDue =
  | { kind: 'owed'; leadMinor: number; ofMinor: number }
  | { kind: 'paid' | 'draft' | 'cancelled'; leadMinor: number };

/**
 * What the Amount due column leads with. An invoice that still owes shows what
 * is left (with its total under it); a paid, draft or cancelled one shows its
 * total on its own, because nothing is owed yet or any more.
 */
export function amountDue(invoice: {
  status: string;
  total_minor: number;
  amount_paid_minor?: number | null;
}): AmountDue {
  if (invoice.status === 'paid') return { kind: 'paid', leadMinor: invoice.total_minor };
  if (invoice.status === 'draft') return { kind: 'draft', leadMinor: invoice.total_minor };
  if (invoice.status === 'cancelled') return { kind: 'cancelled', leadMinor: invoice.total_minor };

  const owed = Math.max(0, invoice.total_minor - (invoice.amount_paid_minor ?? 0));
  return { kind: 'owed', leadMinor: owed, ofMinor: invoice.total_minor };
}
