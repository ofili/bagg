import { describe, expect, it } from 'vitest';

import {
  convertQuote,
  issueQuote,
  loadQuoteBundle,
  prepareQuoteLink,
  prepareQuoteWhatsApp,
  saveQuote,
} from '@/lib/quote-api';
import { quoteToForm, type QuoteDetail } from '@/lib/quote-detail';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';

const QUOTE = {
  id: 'q-1',
  quote_number: 'QUO-0007',
  client_id: 'c-1',
  currency: 'NGN',
  status: 'draft',
  issue_date: '2026-11-01',
  expires_at: '2026-12-01',
  items: [{ id: 'l1', position: 1, description: 'Brand identity', quantity: 2, unit_price_minor: 5_000_000, total_minor: 10_000_000 }],
  discount_minor: 0,
  tax_rate_percent: 7.5,
  wht_rate_percent: 5,
  deposit_percentage: 40,
  notes: 'Thanks',
} as unknown as QuoteDetail;

const form = () => quoteToForm(QUOTE);

const lastCall = (fetchMock: ReturnType<typeof mockFetch>) => fetchMock.calls.at(-1)!;
const bodyOf = (fetchMock: ReturnType<typeof mockFetch>) => JSON.parse(String(lastCall(fetchMock).init?.body));

const loadRoutes = (revisions: () => Response | object): FetchRoute[] => [
  { match: /^GET \/api\/quotes\/q%2F1$/, respond: () => QUOTE },
  { match: 'GET /api/quotes/q%2F1/revisions', respond: revisions },
];

describe('loadQuoteBundle', () => {
  it('loads the quote and its revisions, encoding the id', async () => {
    const fetchMock = mockFetch(loadRoutes(() => [{ id: 'rev-1' }]));

    const bundle = await loadQuoteBundle('q/1');

    expect(bundle.quote).toEqual(QUOTE);
    expect(bundle.revisions).toEqual([{ id: 'rev-1' }]);
    expect(fetchMock.calls.every((c) => c.init?.credentials === 'include')).toBe(true);
  });

  it.each([
    ['a 404', () => json({}, 404)],
    ['a server error', () => json({}, 500)],
    ['an answer that is not a list', () => ({ detail: 'surprise' })],
  ])('still returns the quote when the revisions list gives %s', async (_name, revisions) => {
    mockFetch(loadRoutes(revisions));

    expect((await loadQuoteBundle('q/1')).revisions).toEqual([]);
  });

  it('still returns the quote when the revisions request fails outright', async () => {
    mockFetch(loadRoutes(() => Promise.reject(new TypeError('offline')) as never));

    expect((await loadQuoteBundle('q/1')).revisions).toEqual([]);
  });

  it('fails if the quote itself cannot be loaded, with the reason and status', async () => {
    mockFetch([{ match: 'GET /api/quotes/q%2F1', respond: () => json({ detail: 'Quote not found.' }, 404) }]);

    await expect(loadQuoteBundle('q/1')).rejects.toMatchObject({ message: 'Quote not found.', status: 404 });
  });

  it('falls back to a plain message', async () => {
    mockFetch([{ match: 'GET /api/quotes/q%2F1', respond: () => json({}, 500) }]);

    await expect(loadQuoteBundle('q/1')).rejects.toThrow('Quote could not be loaded.');
  });
});

describe('saveQuote', () => {
  it('updates a draft in place with PATCH', async () => {
    const fetchMock = mockFetch([{ match: 'PATCH /api/quotes/q-1', respond: () => QUOTE }]);

    await saveQuote('q-1', form());

    expect(lastCall(fetchMock).method).toBe('PATCH');
    expect(lastCall(fetchMock).init?.credentials).toBe('include');
    expect(bodyOf(fetchMock)).toMatchObject({
      client_id: 'c-1',
      items: [{ description: 'Brand identity', quantity: 2, unit_price_minor: 5_000_000 }],
      tax_rate_percent: 7.5,
    });
    expect(bodyOf(fetchMock)).not.toHaveProperty('reason');
  });

  it('never edits an issued quote: a revision is a new POST with the reason', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/quotes/q-1/revise', respond: () => QUOTE }]);

    await saveQuote('q-1', form(), { reason: '  Scope grew  ' });

    expect(lastCall(fetchMock).method).toBe('POST');
    expect(lastCall(fetchMock).url).toBe('/api/quotes/q-1/revise');
    expect(bodyOf(fetchMock)).toMatchObject({ reason: 'Scope grew', tax_rate_percent: 7.5 });
  });

  it('gives a revision a default reason when none is typed', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/quotes/q-1/revise', respond: () => QUOTE }]);

    await saveQuote('q-1', form(), { reason: '   ' });

    expect(bodyOf(fetchMock).reason).toBe('Scope or pricing adjustment');
  });

  it('returns what the server saved', async () => {
    mockFetch([{ match: 'PATCH /api/quotes/q-1', respond: () => ({ ...QUOTE, version: 2 }) }]);

    await expect(saveQuote('q-1', form())).resolves.toMatchObject({ version: 2 });
  });

  it('shows the server\'s reason, or says which kind of save failed', async () => {
    mockFetch([{ match: 'PATCH /api/quotes/q-1', respond: () => json({ detail: 'Quote is locked.' }, 409) }]);
    await expect(saveQuote('q-1', form())).rejects.toThrow('Quote is locked.');

    mockFetch([{ match: 'PATCH /api/quotes/q-1', respond: () => json({}, 500) }]);
    await expect(saveQuote('q-1', form())).rejects.toThrow('Could not save the quote.');

    mockFetch([{ match: 'POST /api/quotes/q-1/revise', respond: () => json({}, 500) }]);
    await expect(saveQuote('q-1', form(), { reason: 'x' })).rejects.toThrow('Could not create a revised quote.');
  });
});

describe('issueQuote', () => {
  it('issues with a bare POST', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/quotes/q-1/finalize', respond: () => json({}) }]);

    await issueQuote('q-1');

    expect(lastCall(fetchMock).init?.body).toBeUndefined();
  });

  it('shows why it failed', async () => {
    mockFetch([{ match: 'POST /api/quotes/q-1/finalize', respond: () => json({ detail: 'Add a line item first.' }, 422) }]);
    await expect(issueQuote('q-1')).rejects.toThrow('Add a line item first.');

    mockFetch([{ match: 'POST /api/quotes/q-1/finalize', respond: () => json({}, 500) }]);
    await expect(issueQuote('q-1')).rejects.toThrow('Could not issue this quote.');
  });
});

describe('sharing', () => {
  it('prepares the public link without emailing the client', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/quotes/q-1/send', respond: () => ({ share_url: 'https://app.bagg.test/q/t' }) }]);

    expect(await prepareQuoteLink('q-1')).toEqual({ kind: 'prepared', result: { share_url: 'https://app.bagg.test/q/t' } });
    expect(bodyOf(fetchMock)).toEqual({ send_email: false });
  });

  it('prepares a WhatsApp link', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/quotes/q-1/send', respond: () => ({ whatsapp_share_url: 'https://wa.me/?text=x' }) }]);

    expect(await prepareQuoteWhatsApp('q-1')).toEqual({ kind: 'prepared', result: { whatsapp_share_url: 'https://wa.me/?text=x' } });
    expect(bodyOf(fetchMock)).toEqual({ delivery_channel: 'whatsapp' });
  });

  it('reports a used-up plan (402) as "upgrade required", never as an error', async () => {
    mockFetch([{ match: 'POST /api/quotes/q-1/send', respond: () => json({ detail: 'Plan limit' }, 402) }]);

    expect(await prepareQuoteLink('q-1')).toEqual({ kind: 'upgrade_required' });
    expect(await prepareQuoteWhatsApp('q-1')).toEqual({ kind: 'upgrade_required' });
  });

  it('reports every other failure with the reason', async () => {
    mockFetch([{ match: 'POST /api/quotes/q-1/send', respond: () => json({ detail: 'Mail down.' }, 502) }]);
    await expect(prepareQuoteLink('q-1')).rejects.toMatchObject({ message: 'Mail down.', status: 502 });

    mockFetch([{ match: 'POST /api/quotes/q-1/send', respond: () => json({}, 500) }]);
    await expect(prepareQuoteLink('q-1')).rejects.toThrow('Could not prepare the quote for sharing.');
  });
});

describe('convertQuote', () => {
  it('returns the new invoice', async () => {
    mockFetch([{ match: 'POST /api/quotes/q-1/convert', respond: () => ({ id: 'inv-9', invoice_number: 'INV-0099' }) }]);

    await expect(convertQuote('q-1')).resolves.toEqual({ id: 'inv-9', invoice_number: 'INV-0099' });
  });

  it('shows why a conversion failed', async () => {
    mockFetch([{ match: 'POST /api/quotes/q-1/convert', respond: () => json({ detail: 'Already converted.' }, 409) }]);
    await expect(convertQuote('q-1')).rejects.toThrow('Already converted.');

    mockFetch([{ match: 'POST /api/quotes/q-1/convert', respond: () => json({}, 500) }]);
    await expect(convertQuote('q-1')).rejects.toThrow('Could not convert this quote to an invoice.');
  });
});
