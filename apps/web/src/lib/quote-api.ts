/*
 * Every request the quote detail page makes, as plain async functions that
 * throw an Error with a message that is safe to show. See invoice-api.ts.
 */
import {
  buildQuotePayload,
  DEFAULT_REVISION_REASON,
  type QuoteDetail,
  type QuoteForm,
  type QuoteRevision,
} from '@/lib/quote-detail';
import { API_BASE, ApiHttpError, readError } from '@/lib/query';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export interface QuoteBundle {
  quote: QuoteDetail;
  revisions: QuoteRevision[];
}

/**
 * The quote is required. The revisions list is optional: if it is missing or
 * fails, the quote still loads (older servers do not have that endpoint).
 */
export async function loadQuoteBundle(quoteId: string, signal?: AbortSignal): Promise<QuoteBundle> {
  const id = encodeURIComponent(quoteId);

  const response = await fetch(`${API_BASE}/quotes/${id}`, { credentials: 'include', signal });

  if (!response.ok) throw await readError(response, 'Quote could not be loaded.');

  const quote = (await response.json()) as QuoteDetail;

  let revisions: QuoteRevision[] = [];

  try {
    const revisionsResponse = await fetch(`${API_BASE}/quotes/${id}/revisions`, {
      credentials: 'include',
      signal,
    });

    if (revisionsResponse.ok) {
      const data = await revisionsResponse.json();
      revisions = Array.isArray(data) ? (data as QuoteRevision[]) : [];
    }
  } catch {
    revisions = [];
  }

  return { quote, revisions };
}

/**
 * Save the edit form. A draft is updated in place (PATCH). An issued quote is
 * never touched: saving creates a new revision (POST) with the reason given.
 */
export async function saveQuote(
  quoteId: string,
  form: QuoteForm,
  revision?: { reason: string },
): Promise<QuoteDetail> {
  const payload = buildQuotePayload(form);

  const response = await fetch(
    revision ? `${API_BASE}/quotes/${quoteId}/revise` : `${API_BASE}/quotes/${quoteId}`,
    {
      method: revision ? 'POST' : 'PATCH',
      headers: JSON_HEADERS,
      credentials: 'include',
      body: JSON.stringify(
        revision ? { ...payload, reason: revision.reason.trim() || DEFAULT_REVISION_REASON } : payload,
      ),
    },
  );

  if (!response.ok) {
    throw await readError(
      response,
      revision ? 'Could not create a revised quote.' : 'Could not save the quote.',
    );
  }

  return (await response.json()) as QuoteDetail;
}

export async function issueQuote(quoteId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/quotes/${quoteId}/finalize`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) throw await readError(response, 'Could not issue this quote.');
}

export type ShareOutcome<T> = { kind: 'prepared'; result: T } | { kind: 'upgrade_required' };

async function prepareShare<T>(quoteId: string, body: unknown): Promise<ShareOutcome<T>> {
  const response = await fetch(`${API_BASE}/quotes/${quoteId}/send`, {
    method: 'POST',
    headers: JSON_HEADERS,
    credentials: 'include',
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    // The plan's allowance is used up: offer an upgrade rather than an error.
    if (response.status === 402) return { kind: 'upgrade_required' };

    throw await readError(response, 'Could not prepare the quote for sharing.');
  }

  return { kind: 'prepared', result: (await response.json()) as T };
}

/** Prepare the public link. This never emails the client. */
export function prepareQuoteLink(quoteId: string) {
  return prepareShare<{ share_url?: string | null }>(quoteId, { send_email: false });
}

export function prepareQuoteWhatsApp(quoteId: string) {
  return prepareShare<{ whatsapp_share_url?: string | null }>(quoteId, {
    delivery_channel: 'whatsapp',
  });
}

export async function convertQuote(quoteId: string): Promise<{ id: string; invoice_number: string }> {
  const response = await fetch(`${API_BASE}/quotes/${quoteId}/convert`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await readError(response, 'Could not convert this quote to an invoice.');
  }

  return response.json();
}

export { ApiHttpError };
