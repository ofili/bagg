/*
 * Types and pure rules for the invoice detail page.
 *
 * Everything here is plain functions with no React, no fetch and no browser
 * globals (the caller passes the origin), so the rules that decide what a
 * person may do with money can be tested on their own.
 */
import type { StatusEvent } from '@/components/status';
import { todayIso } from '@/lib/date';

// Kept here so existing imports keep working.
export { todayIso };

export interface InvoiceRevision {
  id: string;
  invoice_id: string;
  version: number;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  wht_minor?: number;
  total_minor: number;
  items_snapshot: Array<{
    description: string;
    quantity: number;
    unit_price_minor: number;
    total_minor?: number;
  }>;
  reason?: string | null;
  created_at: string;
}

export interface ReminderJob {
  id: string;
  invoice_id: string;
  reminder_type: string;
  channel: string;
  scheduled_for: string;
  status: string;
  sent_at?: string | null;
}

export interface PaymentClaim {
  id: string;
  amount_minor: number;
  payment_date: string;
  reference?: string | null;
  proof_file_url?: string | null;
  status: string;
  rejection_reason?: string | null;
  confirmed_at?: string | null;
  created_at: string;
}

export interface InvoiceDetail {
  id: string;
  bagg_reference: string;
  invoice_number: string;
  client_id: string;
  client_name?: string | null;
  client_email?: string | null;
  currency: string;
  status: string;
  user_facing_status?: string | null;
  /** Computed by the API; do not re-derive from due_date in the browser. */
  is_overdue?: boolean;
  days_overdue?: number;
  remaining_minor?: number;
  issue_date: string;
  due_date: string;
  items: Array<{
    id: string;
    position?: number;
    description: string;
    quantity: number;
    unit_price_minor: number;
    total_minor: number;
  }>;
  subtotal_minor: number;
  discount_minor: number;
  tax_rate_percent?: number;
  tax_minor: number;
  total_minor: number;
  balance_due_minor?: number;
  wht_minor?: number;
  net_payable_minor?: number;
  amount_paid_minor: number;
  notes?: string | null;
  wht_credit_note_number?: string | null;
  version?: number;
  share_token?: string | null;
  recurring_schedule_id?: string | null;
  recurring_label?: string | null;
  recurring_period_key?: string | null;
  latest_claim?: PaymentClaim | null;
  latest_receipt?: {
    id: string;
    receipt_number: string;
    amount_paid_minor: number;
    balance_remaining_minor?: number;
    payment_date?: string;
    payment_method?: string;
    reference?: string | null;
    confirmation_source?: string;
    provider?: string | null;
    verification_code?: string;
    share_token?: string | null;
  } | null;
  created_at: string;
}

export interface InvoiceReceipt {
  id: string;
  receipt_number: string;
  invoice_id: string;
  invoice_number: string;
  client_name?: string | null;
  currency: string;
  amount_paid_minor: number;
  balance_remaining_minor: number;
  payment_date: string;
  payment_method: string;
  reference?: string | null;
  is_verified: boolean;
  share_url?: string | null;
  created_at: string;
}

export interface InvoiceSendResult {
  detail?: string;
  message?: string;
  email_sent?: boolean;
  email_queued?: boolean;
  recipient_email?: string | null;
  whatsapp_url?: string | null;
}

export type { StatusEvent };

export const PAYMENT_METHODS = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'card', label: 'Card' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'cash', label: 'Cash' },
  { value: 'manual', label: 'Other' },
];

/** Once an invoice is in one of these states, no more payment can be recorded. */
export const TERMINAL_STATUSES = ['paid', 'cancelled', 'void'];

/** States from which an unpaid invoice can still be pulled back to draft. */
const RECALLABLE_STATUSES = ['issued', 'sent', 'viewed', 'overdue'];

/** A non-negative finite number, or 0. Never lets NaN or a negative reach the screen. */
export function safeAmount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, value)
    : 0;
}

/** Only https links may be opened from stored data (proof of payment, for example). */
export function safeExternalUrl(value?: string | null): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The receipts endpoint has answered with both a bare list and `{ items }`. */
export function getReceiptItems(data: unknown): InvoiceReceipt[] | null {
  if (Array.isArray(data)) {
    return data as InvoiceReceipt[];
  }

  if (
    data !== null &&
    typeof data === 'object' &&
    'items' in data &&
    Array.isArray(data.items)
  ) {
    return data.items as InvoiceReceipt[];
  }

  return null;
}

export interface InvoiceState {
  netPayable: number;
  paidMinor: number;
  balanceMinor: number;
  pendingClaims: PaymentClaim[];
  hasPendingClaims: boolean;
  canRecordPayment: boolean;
  canRecall: boolean;
}

/**
 * What can be done with this invoice right now.
 *
 * Recording a payment or recalling the invoice is refused while a client's
 * "I've paid" claim is waiting for review, and also when the claims could not
 * be loaded at all: not knowing is treated as "do not allow", because a
 * second payment recorded on top of an unseen claim would be double-counting.
 */
export function deriveInvoiceState(
  invoice: InvoiceDetail | null,
  claims: PaymentClaim[],
  claimsError: string | null,
): InvoiceState {
  const netPayable =
    invoice?.net_payable_minor && invoice.net_payable_minor > 0
      ? invoice.net_payable_minor
      : (invoice?.total_minor ?? 0);

  const paidMinor = safeAmount(invoice?.amount_paid_minor);

  const balanceMinor = invoice
    ? safeAmount(
        invoice.remaining_minor ??
          invoice.balance_due_minor ??
          Math.max(0, netPayable - paidMinor),
      )
    : 0;

  const pendingClaims = claims.filter((claim) => claim.status === 'pending');
  const hasPendingClaims = pendingClaims.length > 0;

  const canRecordPayment = Boolean(
    invoice &&
      invoice.status !== 'draft' &&
      !TERMINAL_STATUSES.includes(invoice.status) &&
      !hasPendingClaims &&
      !claimsError &&
      balanceMinor > 0,
  );

  const canRecall = Boolean(
    invoice &&
      RECALLABLE_STATUSES.includes(invoice.status) &&
      paidMinor === 0 &&
      !hasPendingClaims &&
      !claimsError,
  );

  return {
    netPayable,
    paidMinor,
    balanceMinor,
    pendingClaims,
    hasPendingClaims,
    canRecordPayment,
    canRecall,
  };
}

export type RecordPaymentCheck =
  | { ok: true; amountMinor: number }
  | { ok: false; error: string };

/**
 * The checks, in order, before money is recorded as received. A payment must
 * be explicitly confirmed by the person, must be positive, and can never be
 * more than what is still owed.
 */
export function validateRecordPayment(input: {
  hasPendingClaims: boolean;
  confirmed: boolean;
  amountMinor: number;
  balanceMinor: number;
}): RecordPaymentCheck {
  if (input.hasPendingClaims) {
    return {
      ok: false,
      error: 'Resolve the pending payment claim before recording another payment.',
    };
  }

  if (!input.confirmed) {
    return {
      ok: false,
      error: 'Confirm that the funds have arrived before recording this payment.',
    };
  }

  if (input.amountMinor <= 0) {
    return { ok: false, error: 'Enter the amount you received.' };
  }

  if (input.amountMinor > input.balanceMinor) {
    return {
      ok: false,
      error: 'The amount received cannot exceed the outstanding balance.',
    };
  }

  return { ok: true, amountMinor: input.amountMinor };
}

/** Returns a message if the address cannot be used to email the invoice. */
export function validateDeliveryEmail(email: string): string | null {
  const trimmed = email.trim();

  if (!trimmed) {
    return 'Enter the client’s email address, or choose WhatsApp.';
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'Enter a valid email address.';
  }

  return null;
}

/** The public client link and a ready-made WhatsApp message containing it. */
export function invoiceShareLinks(
  invoice: Pick<InvoiceDetail, 'share_token' | 'client_name' | 'invoice_number'> | null,
  origin: string | null,
): { shareUrl: string | null; whatsappHref: string | undefined } {
  if (!invoice?.share_token) {
    return { shareUrl: null, whatsappHref: undefined };
  }

  const base = origin ?? '';

  return {
    shareUrl: origin ? `${origin}/i/${invoice.share_token}` : null,
    whatsappHref: `https://wa.me/?text=${encodeURIComponent(
      `Hi ${invoice.client_name || 'there'}, here is invoice ${invoice.invoice_number}: ${base}/i/${invoice.share_token}`,
    )}`,
  };
}
