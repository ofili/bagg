/*
 * Types and pure rules for the quote detail page: how a quote becomes an
 * edit form, how the form is checked, and what is sent when it is saved.
 * No React, no fetch.
 */

export type QuoteLineItem = {
  id: string;
  position: number;
  description: string;
  quantity: number;
  unit_price_minor: number;
  total_minor: number;
};

export type QuoteDetail = {
  id: string;
  bagg_reference: string;
  quote_number: string;
  workspace_id: string;
  client_id: string;
  client_name?: string | null;
  client_email?: string | null;
  sequence_number: number;
  version: number;
  last_revised_at?: string | null;
  currency: string;
  status: string;
  is_expired: boolean;
  issue_date: string;
  expires_at: string;
  items: QuoteLineItem[];
  subtotal_minor: number;
  discount_minor: number;
  tax_rate_percent: number;
  tax_minor: number;
  total_minor: number;
  wht_rate_percent: number;
  wht_minor: number;
  net_payable_minor: number;
  deposit_percentage?: number | null;
  deposit_amount_minor?: number | null;
  notes?: string | null;
  share_token?: string | null;
  share_url?: string | null;
  whatsapp_share_url?: string | null;
  sent_at?: string | null;
  viewed_at?: string | null;
  email_delivery_status?: string | null;
  review_requested_at?: string | null;
  review_reason?: string | null;
  accepted_at?: string | null;
  accepted_by_name?: string | null;
  declined_at?: string | null;
  decline_reason?: string | null;
  invoice_id?: string | null;
  invoice_number?: string | null;
  invoice_status?: string | null;
  effective_status?: string | null;
  has_expense_policy?: boolean | null;
  expense_policy?: {
    reimbursable_categories?: string[];
    per_expense_threshold_minor?: number | null;
    total_expense_cap_minor?: number | null;
    client_approval_required?: boolean;
  } | null;
  created_at: string;
  updated_at: string;
};

export type QuoteRevision = {
  id: string;
  quote_id: string;
  version: number;
  subtotal_minor: number;
  discount_minor: number;
  tax_rate_percent: number;
  tax_minor: number;
  total_minor: number;
  wht_rate_percent: number;
  wht_minor: number;
  net_payable_minor: number;
  deposit_amount_minor?: number | null;
  items_snapshot: Array<{
    description: string;
    quantity: number;
    unit_price_minor: number;
    total_minor?: number;
  }>;
  revised_reason?: string | null;
  created_at: string;
};

/** A line item while it is being edited: everything is text until saved. */
export type DraftItem = {
  _key: string;
  description: string;
  quantity: string;
  unit_price: string;
};

/** Every field of the edit form, as the person sees and types it. */
export type QuoteForm = {
  clientId: string;
  currency: string;
  issueDate: string;
  expiresAt: string;
  discount: string;
  taxRate: string;
  whtRate: string;
  depositPercentage: string;
  notes: string;
  items: DraftItem[];
};

export const DEFAULT_REVISION_REASON = 'Scope or pricing adjustment';

/** A typed amount in major units to minor units. Blank, invalid or negative is 0. */
export function priceToMinor(value: string): number {
  const amount = Number(value);

  if (!Number.isFinite(amount) || amount < 0) return 0;

  return Math.round(amount * 100);
}

export function fromMinor(value: number | null | undefined): string {
  return ((value || 0) / 100).toFixed(2);
}

/** Only a draft can be edited in place; anything issued must be revised. */
export function isEditableDraft(quote: Pick<QuoteDetail, 'status'>): boolean {
  return quote.status === 'draft';
}

export function canStartRevision(quote: Pick<QuoteDetail, 'status'>): boolean {
  return ['issued', 'sent', 'viewed', 'review_requested', 'declined'].includes(quote.status);
}

const randomKey = () => Math.random().toString(36).slice(2, 9);

export function newDraftItem(): DraftItem {
  return { _key: randomKey(), description: '', quantity: '1', unit_price: '0.00' };
}

/** Fill the edit form from a saved quote. */
export function quoteToForm(quote: QuoteDetail): QuoteForm {
  return {
    clientId: quote.client_id,
    currency: quote.currency,
    issueDate: quote.issue_date,
    expiresAt: quote.expires_at,
    discount: fromMinor(quote.discount_minor),
    taxRate: String(quote.tax_rate_percent ?? 0),
    whtRate: String(quote.wht_rate_percent ?? 0),
    depositPercentage:
      quote.deposit_percentage == null ? '' : String(quote.deposit_percentage),
    notes: quote.notes || '',
    items: quote.items.map((item) => ({
      _key: item.id || randomKey(),
      description: item.description,
      quantity: String(item.quantity),
      unit_price: fromMinor(item.unit_price_minor),
    })),
  };
}

/** The first problem with the form, in the order the person meets the fields, or null. */
export function validateQuoteForm(form: QuoteForm): string | null {
  if (!form.clientId.trim()) return 'A client is required.';
  if (!form.currency.trim()) return 'Currency is required.';
  if (!form.issueDate || !form.expiresAt) return 'Issue and expiry dates are required.';
  if (form.expiresAt < form.issueDate) return 'Expiry date cannot be before the issue date.';
  if (form.items.length === 0) return 'Add at least one line item.';

  for (const [index, item] of form.items.entries()) {
    if (!item.description.trim()) {
      return `Enter a description for line item ${index + 1}.`;
    }

    if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1) {
      return `Quantity for line item ${index + 1} must be a whole number of at least 1.`;
    }

    if (!Number.isFinite(Number(item.unit_price)) || Number(item.unit_price) < 0) {
      return `Enter a valid unit price for line item ${index + 1}.`;
    }
  }

  const outOfRange = (text: string) =>
    !Number.isFinite(Number(text)) || Number(text) < 0 || Number(text) > 100;

  if (outOfRange(form.taxRate)) return 'Tax rate must be between 0 and 100.';
  if (outOfRange(form.whtRate)) return 'WHT rate must be between 0 and 100.';

  if (form.depositPercentage.trim() !== '' && outOfRange(form.depositPercentage)) {
    return 'Deposit percentage must be between 0 and 100.';
  }

  return null;
}

/** What is sent to the server when the form is saved. */
export function buildQuotePayload(form: QuoteForm) {
  return {
    client_id: form.clientId,
    currency: form.currency.trim().toUpperCase(),
    issue_date: form.issueDate,
    expires_at: form.expiresAt,
    items: form.items.map((item) => ({
      description: item.description.trim(),
      quantity: Number(item.quantity),
      unit_price_minor: priceToMinor(item.unit_price),
    })),
    discount_minor: priceToMinor(form.discount),
    tax_rate_percent: Number(form.taxRate),
    wht_rate_percent: Number(form.whtRate),
    deposit_percentage:
      form.depositPercentage.trim() === '' ? null : Number(form.depositPercentage),
    notes: form.notes.trim() || null,
  };
}
