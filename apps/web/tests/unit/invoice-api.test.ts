import { describe, expect, it } from 'vitest';

import {
  confirmClaim,
  deliverInvoice,
  finalizeInvoice,
  loadInvoiceBundle,
  readError,
  recallInvoice,
  recordPayment,
  regenerateShareLink,
  rejectClaim,
  requestWhatsAppNudge,
  saveClientEmail,
  updateWhtCreditNote,
} from '@/lib/invoice-api';
import { ApiHttpError } from '@/lib/query';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';

const lastCall = (fetchMock: ReturnType<typeof mockFetch>) => fetchMock.calls.at(-1)!;
const bodyOf = (fetchMock: ReturnType<typeof mockFetch>) => JSON.parse(String(lastCall(fetchMock).init?.body));

const INVOICE = { id: 'inv/1', invoice_number: 'INV-1' };

// Answers are `unknown` so tests can feed in deliberately malformed bodies.
type Answer = () => unknown;

function bundleRoutes(over: Record<string, Answer> = {}): FetchRoute[] {
  const answers: Record<string, Answer> = {
    invoice: () => INVOICE,
    events: () => [{ id: 'e1' }],
    claims: () => [{ id: 'cl1', status: 'pending' }],
    receipts: () => ({ items: [{ id: 'r1' }] }),
    revisions: () => [{ id: 'rev1' }],
    reminders: () => [{ id: 'rem1' }],
    ...over,
  };

  return [
    { match: /^GET \/api\/invoices\/inv%2F1$/, respond: () => answers.invoice() as object },
    { match: 'GET /api/invoices/inv%2F1/status-events', respond: () => answers.events() as object },
    { match: 'GET /api/invoices/inv%2F1/claims', respond: () => answers.claims() as object },
    { match: 'GET /api/receipts?invoice_id=inv%2F1', respond: () => answers.receipts() as object },
    { match: 'GET /api/invoices/inv%2F1/revisions', respond: () => answers.revisions() as object },
    { match: 'GET /api/reminders/invoices/inv%2F1', respond: () => answers.reminders() as object },
  ];
}

describe('readError', () => {
  it('prefers the server\'s detail, then its message, then the fallback', async () => {
    expect((await readError(json({ detail: 'Locked', message: 'm' }, 409), 'fb')).message).toBe('Locked');
    expect((await readError(json({ message: 'Try later' }, 503), 'fb')).message).toBe('Try later');
    expect((await readError(json({}, 500), 'fb')).message).toBe('fb');
    expect((await readError(new Response('<html>', { status: 502 }), 'fb')).message).toBe('fb');
  });

  it('keeps the status, so a 404 is not retried like a 500', async () => {
    const error = await readError(json({}, 404), 'fb');
    expect(error).toBeInstanceOf(ApiHttpError);
    expect(error.status).toBe(404);
  });
});

describe('loadInvoiceBundle', () => {
  it('loads the invoice and every supporting list, encoding the id', async () => {
    const fetchMock = mockFetch(bundleRoutes());
    const bundle = await loadInvoiceBundle('inv/1');

    expect(bundle.invoice).toEqual(INVOICE);
    expect(bundle.events).toEqual([{ id: 'e1' }]);
    expect(bundle.claims).toEqual([{ id: 'cl1', status: 'pending' }]);
    expect(bundle.receipts).toEqual([{ id: 'r1' }]);
    expect(bundle.revisions).toEqual([{ id: 'rev1' }]);
    expect(bundle.reminders).toEqual([{ id: 'rem1' }]);
    expect([bundle.eventsError, bundle.claimsError, bundle.receiptsError]).toEqual([null, null, null]);

    expect(fetchMock.calls).toHaveLength(6);
    for (const call of fetchMock.calls) {
      expect(call.init).toMatchObject({ credentials: 'include', cache: 'no-store' });
    }
  });

  it('fails outright if the invoice itself cannot be loaded, with the server\'s reason', async () => {
    mockFetch(bundleRoutes({ invoice: () => json({ detail: 'Invoice not found.' }, 404) }));

    await expect(loadInvoiceBundle('inv/1')).rejects.toMatchObject({ message: 'Invoice not found.', status: 404 });
  });

  it('uses a plain message if the server gives no reason', async () => {
    mockFetch(bundleRoutes({ invoice: () => json({}, 500) }));

    await expect(loadInvoiceBundle('inv/1')).rejects.toThrow('Invoice could not be loaded.');
  });

  it('still returns the invoice when a supporting list fails, and reports which one', async () => {
    mockFetch(
      bundleRoutes({
        events: () => json({}, 500),
        claims: () => json({}, 500),
        receipts: () => json({}, 500),
        revisions: () => json({}, 500),
        reminders: () => json({}, 500),
      }),
    );

    const bundle = await loadInvoiceBundle('inv/1');

    expect(bundle.invoice).toEqual(INVOICE);
    expect(bundle).toMatchObject({
      events: [],
      claims: [],
      receipts: [],
      revisions: [],
      reminders: [],
      eventsError: 'Status history could not be loaded.',
      claimsError: 'Payment claims could not be loaded.',
      receiptsError: 'Receipt history could not be loaded.',
    });
  });

  it('counts a network failure the same way', async () => {
    mockFetch([
      ...bundleRoutes(),
    ].map((route) => (String(route.match).includes('claims') ? { ...route, respond: () => Promise.reject(new TypeError('offline')) as never } : route)));

    const bundle = await loadInvoiceBundle('inv/1');

    expect(bundle.claimsError).toBe('Payment claims could not be loaded.');
  });

  it('treats a 200 that is not a list as a failure, instead of crashing the page or reading it as "no claims"', async () => {
    mockFetch(
      bundleRoutes({
        claims: () => ({ detail: 'surprise' }),
        events: () => 'oops',
        revisions: () => null,
        reminders: () => ({}),
      }),
    );

    const bundle = await loadInvoiceBundle('inv/1');

    expect(bundle.claims).toEqual([]);
    expect(bundle.claimsError).toBe('Payment claims could not be loaded.');
    expect(bundle.eventsError).toBe('Status history could not be loaded.');
    expect(bundle.revisions).toEqual([]);
    expect(bundle.reminders).toEqual([]);
  });

  it('accepts receipts as a bare list, and reports a malformed answer', async () => {
    mockFetch(bundleRoutes({ receipts: () => [{ id: 'r9' }] }));
    expect((await loadInvoiceBundle('inv/1')).receipts).toEqual([{ id: 'r9' }]);

    mockFetch(bundleRoutes({ receipts: () => ({ items: 'nope' }) }));
    const bad = await loadInvoiceBundle('inv/1');
    expect(bad.receipts).toEqual([]);
    expect(bad.receiptsError).toBe('Receipt history could not be loaded.');
  });
});

describe('money requests', () => {
  it('records a payment in minor units, always flagged as confirmed by the person', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/receipts/invoice/inv-1', respond: () => json({}, 201) }]);

    await recordPayment('inv-1', { amountMinor: 2_500_050, paymentDate: '2026-11-20', paymentMethod: 'cash', reference: '  TRF-1  ' });

    expect(lastCall(fetchMock).init?.credentials).toBe('include');
    expect(bodyOf(fetchMock)).toEqual({
      amount_paid_minor: 2_500_050,
      payment_date: '2026-11-20',
      payment_method: 'cash',
      reference: 'TRF-1',
      confirm_received: true,
    });
  });

  it('sends no reference rather than an empty one', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/receipts/invoice/inv-1', respond: () => json({}) }]);

    await recordPayment('inv-1', { amountMinor: 100, paymentDate: '2026-11-20', paymentMethod: 'cash', reference: '   ' });

    expect(bodyOf(fetchMock).reference).toBeNull();
  });

  it('reports why recording failed', async () => {
    mockFetch([{ match: 'POST /api/receipts/invoice/inv-1', respond: () => json({ detail: 'This invoice is locked.' }, 409) }]);

    await expect(
      recordPayment('inv-1', { amountMinor: 100, paymentDate: '2026-11-20', paymentMethod: 'cash', reference: '' }),
    ).rejects.toThrow('This invoice is locked.');
  });

  it('falls back to a plain message', async () => {
    mockFetch([{ match: 'POST /api/receipts/invoice/inv-1', respond: () => json({}, 500) }]);

    await expect(
      recordPayment('inv-1', { amountMinor: 100, paymentDate: '2026-11-20', paymentMethod: 'cash', reference: '' }),
    ).rejects.toThrow('Failed to record payment.');
  });

  it('confirms a claim with an empty JSON body', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/claims/cl-1/confirm', respond: () => json({}) }]);

    await confirmClaim('inv-1', 'cl-1');

    expect(bodyOf(fetchMock)).toEqual({});
    await expect(confirmClaim('inv-1', 'cl-9')).rejects.toThrow('Unmocked');
  });

  it('rejects a claim with a trimmed reason', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/claims/cl-1/reject', respond: () => json({}) }]);

    await rejectClaim('inv-1', 'cl-1', '  Funds not found  ');

    expect(bodyOf(fetchMock)).toEqual({ rejection_reason: 'Funds not found' });
  });

  it('records the WHT credit note number, trimmed, with PATCH', async () => {
    const fetchMock = mockFetch([{ match: 'PATCH /api/invoices/inv-1/wht', respond: () => json({}) }]);

    await updateWhtCreditNote('inv-1', '  WHT-77 ');

    expect(lastCall(fetchMock).method).toBe('PATCH');
    expect(bodyOf(fetchMock)).toEqual({ wht_credit_note_number: 'WHT-77' });
  });

  it.each([
    ['confirm', () => confirmClaim('inv-1', 'cl-1'), 'POST /api/invoices/inv-1/claims/cl-1/confirm', 'Failed to confirm claim.'],
    ['reject', () => rejectClaim('inv-1', 'cl-1', 'x'), 'POST /api/invoices/inv-1/claims/cl-1/reject', 'Could not reject payment claim.'],
    ['WHT', () => updateWhtCreditNote('inv-1', 'x'), 'PATCH /api/invoices/inv-1/wht', 'Could not update WHT credit note.'],
  ])('%s: falls back to a plain message on failure', async (_name, call, route, message) => {
    mockFetch([{ match: route, respond: () => json({}, 500) }]);
    await expect(call()).rejects.toThrow(message);
  });
});

describe('lifecycle requests', () => {
  it('issues a draft with a bare POST', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/finalize', respond: () => json({}) }]);

    await finalizeInvoice('inv-1');

    expect(lastCall(fetchMock).init?.body).toBeUndefined();
    expect(lastCall(fetchMock).init?.credentials).toBe('include');
  });

  it('shows why issuing failed', async () => {
    mockFetch([{ match: 'POST /api/invoices/inv-1/finalize', respond: () => json({ detail: 'Add a line item first.' }, 422) }]);

    await expect(finalizeInvoice('inv-1')).rejects.toThrow('Add a line item first.');
  });

  it('recalls with a trimmed reason, or none', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/recall', respond: () => json({}) }]);

    await recallInvoice('inv-1', '  Wrong amount  ');
    expect(bodyOf(fetchMock)).toEqual({ reason: 'Wrong amount' });

    await recallInvoice('inv-1', '   ');
    expect(lastCall(fetchMock).init?.body).toBe('{}');
  });

  it('saves a corrected client email with PATCH', async () => {
    const fetchMock = mockFetch([{ match: 'PATCH /api/clients/c-1', respond: () => json({}) }]);

    await saveClientEmail('c-1', 'new@example.com');

    expect(lastCall(fetchMock).method).toBe('PATCH');
    expect(bodyOf(fetchMock)).toEqual({ email: 'new@example.com' });
  });
});

describe('deliverInvoice', () => {
  it('asks the server to email, or only to prepare a WhatsApp link', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/send', respond: () => json({ email_sent: true, recipient_email: 'a@b.co' }) }]);

    expect(await deliverInvoice('inv-1', 'email')).toEqual({ kind: 'delivered', result: { email_sent: true, recipient_email: 'a@b.co' } });
    expect(bodyOf(fetchMock)).toEqual({ send_email: true });

    await deliverInvoice('inv-1', 'whatsapp');
    expect(bodyOf(fetchMock)).toEqual({ send_email: false });
  });

  it('reports an exhausted plan (402) as "upgrade required", not as an error', async () => {
    mockFetch([{ match: 'POST /api/invoices/inv-1/send', respond: () => json({ detail: 'Plan limit' }, 402) }]);

    expect(await deliverInvoice('inv-1', 'email')).toEqual({ kind: 'upgrade_required' });
  });

  it('reports every other failure with the server\'s reason', async () => {
    mockFetch([{ match: 'POST /api/invoices/inv-1/send', respond: () => json({ message: 'Mail provider is down.' }, 502) }]);

    await expect(deliverInvoice('inv-1', 'email')).rejects.toMatchObject({ message: 'Mail provider is down.', status: 502 });
  });

  it('falls back to a plain message when the failure has no readable body', async () => {
    mockFetch([{ match: 'POST /api/invoices/inv-1/send', respond: () => new Response('boom', { status: 500 }) }]);

    await expect(deliverInvoice('inv-1', 'email')).rejects.toThrow('Could not deliver this invoice.');
  });
});

describe('sharing and reminders', () => {
  it('returns the WhatsApp reminder link', async () => {
    mockFetch([{ match: 'GET /api/reminders/invoices/inv-1/nudge/whatsapp', respond: () => ({ whatsapp_url: 'https://wa.me/?text=hi' }) }]);

    await expect(requestWhatsAppNudge('inv-1')).resolves.toBe('https://wa.me/?text=hi');
  });

  it('refuses an answer with no link', async () => {
    mockFetch([{ match: 'GET /api/reminders/invoices/inv-1/nudge/whatsapp', respond: () => ({}) }]);

    await expect(requestWhatsAppNudge('inv-1')).rejects.toThrow('A WhatsApp reminder link could not be generated.');
  });

  it('shows why a reminder could not be made', async () => {
    mockFetch([{ match: 'GET /api/reminders/invoices/inv-1/nudge/whatsapp', respond: () => json({ detail: 'No phone number.' }, 422) }]);

    await expect(requestWhatsAppNudge('inv-1')).rejects.toThrow('No phone number.');
  });

  it('regenerates the public link with a bare POST', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/invoices/inv-1/share-link/regenerate', respond: () => json({}) }]);

    await regenerateShareLink('inv-1');

    expect(lastCall(fetchMock).init?.body).toBeUndefined();
  });

  it('shows why regenerating failed', async () => {
    mockFetch([{ match: 'POST /api/invoices/inv-1/share-link/regenerate', respond: () => json({}, 500) }]);

    await expect(regenerateShareLink('inv-1')).rejects.toThrow('Could not regenerate share link.');
  });
});
