/*
 * Every request the invoice detail page makes, as plain async functions.
 *
 * - Each one throws an Error whose message is safe to show the person: the
 *   server's own reason when it gave one, otherwise a plain fallback.
 * - Errors carry the HTTP status (ApiHttpError), so the query layer can skip
 *   retrying a 404 or 403.
 * - No React in here, so each call can be tested against a mocked fetch.
 */
import {
  getReceiptItems,
  type InvoiceDetail,
  type InvoiceReceipt,
  type InvoiceRevision,
  type InvoiceSendResult,
  type PaymentClaim,
  type ReminderJob,
  type StatusEvent,
} from '@/lib/invoice-detail';
import { API_BASE, ApiHttpError, readError } from '@/lib/query';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

const enc = encodeURIComponent;

// Kept here so existing imports keep working.
export { readError };

async function post(path: string, body?: unknown): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: body === undefined ? undefined : JSON_HEADERS,
    credentials: 'include',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function send(
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  fallback: string,
): Promise<void> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: JSON_HEADERS,
    credentials: 'include',
    body: JSON.stringify(body),
  });

  if (!response.ok) throw await readError(response, fallback);
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function fetchOptional<T>(
  url: string,
  signal?: AbortSignal,
): Promise<{ data: T | null; failed: boolean }> {
  try {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });

    if (!response.ok) return { data: null, failed: true };

    return { data: (await response.json()) as T, failed: false };
  } catch {
    return { data: null, failed: true };
  }
}

/**
 * A supporting list counts as failed if the request failed OR the server
 * answered 200 with something that is not a list. A malformed answer must
 * not crash the page, and for claims it must not read as "no claims".
 */
function asList<T>(result: { data: unknown; failed: boolean }): { items: T[]; failed: boolean } {
  if (result.failed || !Array.isArray(result.data)) {
    return { items: [], failed: true };
  }

  return { items: result.data as T[], failed: false };
}

export interface InvoiceBundle {
  invoice: InvoiceDetail;
  events: StatusEvent[];
  claims: PaymentClaim[];
  receipts: InvoiceReceipt[];
  revisions: InvoiceRevision[];
  reminders: ReminderJob[];
  eventsError: string | null;
  claimsError: string | null;
  receiptsError: string | null;
}

/**
 * The invoice is the required resource: if it cannot be loaded, this throws.
 * Events, claims, receipts, revisions and reminders are supporting resources:
 * if one fails, the invoice still loads and that section reports its own error.
 *
 * A failed claims lookup matters beyond its own section. The page treats
 * "claims unknown" as "do not allow recording a payment".
 */
export async function loadInvoiceBundle(invoiceId: string, signal?: AbortSignal): Promise<InvoiceBundle> {
  const id = enc(invoiceId);

  const invoiceResponse = await fetch(`${API_BASE}/invoices/${id}`, {
    credentials: 'include',
    cache: 'no-store',
    signal,
  });

  if (!invoiceResponse.ok) {
    throw await readError(invoiceResponse, 'Invoice could not be loaded.');
  }

  const invoice = (await invoiceResponse.json()) as InvoiceDetail;

  const [events, claims, receipts, revisions, reminders] = await Promise.all([
    fetchOptional<StatusEvent[]>(`${API_BASE}/invoices/${id}/status-events`, signal),
    fetchOptional<PaymentClaim[]>(`${API_BASE}/invoices/${id}/claims`, signal),
    fetchOptional<unknown>(`${API_BASE}/receipts?invoice_id=${id}`, signal),
    fetchOptional<InvoiceRevision[]>(`${API_BASE}/invoices/${id}/revisions`, signal),
    fetchOptional<ReminderJob[]>(`${API_BASE}/reminders/invoices/${id}`, signal),
  ]);

  const receiptItems = receipts.data ? getReceiptItems(receipts.data) : null;

  const eventList = asList<StatusEvent>(events);
  const claimList = asList<PaymentClaim>(claims);
  const revisionList = asList<InvoiceRevision>(revisions);
  const reminderList = asList<ReminderJob>(reminders);

  return {
    invoice,
    events: eventList.items,
    claims: claimList.items,
    receipts: receiptItems ?? [],
    revisions: revisionList.items,
    reminders: reminderList.items,
    eventsError: eventList.failed ? 'Status history could not be loaded.' : null,
    claimsError: claimList.failed ? 'Payment claims could not be loaded.' : null,
    receiptsError:
      receipts.failed || receiptItems === null ? 'Receipt history could not be loaded.' : null,
  };
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export interface RecordPaymentInput {
  amountMinor: number;
  paymentDate: string;
  paymentMethod: string;
  reference: string;
}

/** The provider says money arrived. `confirm_received` is always true: the person ticked the box. */
export async function recordPayment(invoiceId: string, input: RecordPaymentInput): Promise<void> {
  await send(
    'POST',
    `/receipts/invoice/${invoiceId}`,
    {
      amount_paid_minor: input.amountMinor,
      payment_date: input.paymentDate,
      payment_method: input.paymentMethod,
      reference: input.reference.trim() || null,
      confirm_received: true,
    },
    'Failed to record payment.',
  );
}

export async function confirmClaim(invoiceId: string, claimId: string): Promise<void> {
  await send('POST', `/invoices/${invoiceId}/claims/${claimId}/confirm`, {}, 'Failed to confirm claim.');
}

export async function rejectClaim(invoiceId: string, claimId: string, reason: string): Promise<void> {
  await send(
    'POST',
    `/invoices/${invoiceId}/claims/${claimId}/reject`,
    { rejection_reason: reason.trim() },
    'Could not reject payment claim.',
  );
}

export async function updateWhtCreditNote(invoiceId: string, creditNoteNumber: string): Promise<void> {
  await send(
    'PATCH',
    `/invoices/${invoiceId}/wht`,
    { wht_credit_note_number: creditNoteNumber.trim() },
    'Could not update WHT credit note.',
  );
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export async function finalizeInvoice(invoiceId: string): Promise<void> {
  const response = await post(`/invoices/${invoiceId}/finalize`);

  if (!response.ok) {
    throw await readError(response, 'Could not approve and issue this invoice.');
  }
}

export async function recallInvoice(invoiceId: string, reason: string): Promise<void> {
  await send(
    'POST',
    `/invoices/${invoiceId}/recall`,
    { reason: reason.trim() || undefined },
    'Could not recall invoice.',
  );
}

export async function saveClientEmail(clientId: string, email: string): Promise<void> {
  await send('PATCH', `/clients/${clientId}`, { email }, 'Could not save the client email address.');
}

export type DeliveryOutcome =
  | { kind: 'delivered'; result: InvoiceSendResult }
  | { kind: 'upgrade_required' };

/**
 * Ask the server to send the invoice. A 402 is not an error to show: it means
 * the plan's allowance is used up, and the page offers an upgrade instead.
 */
export async function deliverInvoice(
  invoiceId: string,
  method: 'email' | 'whatsapp',
): Promise<DeliveryOutcome> {
  const response = await post(`/invoices/${invoiceId}/send`, { send_email: method === 'email' });
  const result = (await response.json().catch(() => ({}))) as InvoiceSendResult;

  if (!response.ok) {
    if (response.status === 402) return { kind: 'upgrade_required' };

    throw new ApiHttpError(
      response.status,
      result.detail || result.message || 'Could not deliver this invoice.',
    );
  }

  return { kind: 'delivered', result };
}

// ---------------------------------------------------------------------------
// Sharing and reminders
// ---------------------------------------------------------------------------

/** Returns the wa.me link for a reminder message. */
export async function requestWhatsAppNudge(invoiceId: string): Promise<string> {
  const response = await fetch(`${API_BASE}/reminders/invoices/${invoiceId}/nudge/whatsapp`, {
    credentials: 'include',
  });

  if (!response.ok) throw await readError(response, 'Could not generate WhatsApp reminder.');

  const result = await response.json();

  if (!result.whatsapp_url) {
    throw new Error('A WhatsApp reminder link could not be generated.');
  }

  return result.whatsapp_url as string;
}

export async function regenerateShareLink(invoiceId: string): Promise<void> {
  const response = await post(`/invoices/${invoiceId}/share-link/regenerate`);

  if (!response.ok) throw await readError(response, 'Could not regenerate share link.');
}
