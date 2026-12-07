import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { addDays, toIsoDate, useInvoiceDraft } from '@/hooks/useInvoiceDraft';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { QueryWrapper } from '../helpers/render';

const ADA = { id: 'c-ada', name: 'Ada Ltd', email: 'ada@example.com', preferred_currency: 'NGN', default_payment_terms_days: 30 };
const BOB = { id: 'c-bob', name: 'Bob Inc', email: 'bob@example.com', preferred_currency: 'USD', default_payment_terms_days: 7 };

const item = (over: Partial<{ id: string; description: string; quantity: number; unit_price: string }> = {}) => ({
  id: crypto.randomUUID(),
  description: 'Logo design',
  quantity: 1,
  unit_price: '100',
  ...over,
});

function routes(extra: FetchRoute[] = []): FetchRoute[] {
  return [
    ...extra,
    { match: 'GET /api/clients', respond: () => [ADA, BOB] },
    { match: 'GET /api/payments/profiles/validate/NGN', respond: () => ({ has_profile: true, message: '' }) },
    { match: 'GET /api/payments/profiles/validate/USD', respond: () => ({ has_profile: false, message: '' }) },
  ];
}

async function ready(extra: FetchRoute[] = []) {
  const fetchMock = mockFetch(routes(extra));
  const hook = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.clientsLoaded).toBe(true));
  await waitFor(() => expect(hook.result.current.profileValidation.status).toBe('ready'));
  return { ...hook, fetchMock };
}

const set = (result: { current: ReturnType<typeof useInvoiceDraft> }, fn: (draft: ReturnType<typeof useInvoiceDraft>) => void) =>
  act(() => fn(result.current));

describe('date helpers', () => {
  it('adds days without drifting across month, year and leap-day boundaries', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29'); // leap year
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2026-11-04', 30)).toBe('2026-12-04');
    expect(addDays('2026-11-04', 0)).toBe('2026-11-04');
  });

  it('formats a local date as ISO, padding month and day', () => {
    expect(toIsoDate(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('useInvoiceDraft: setup', () => {
  it('starts from the first client: their currency, and their payment terms for the due date', async () => {
    const { result } = await ready();

    expect(result.current.selectedClientId).toBe('c-ada');
    expect(result.current.currency).toBe('NGN');
    expect(result.current.dueDate).toBe(addDays(result.current.issueDate, 30));
  });

  it('reports a failed client load instead of quietly showing an empty list', async () => {
    mockFetch([
      { match: 'GET /api/clients', respond: () => json({}, 500) },
      { match: 'GET /api/payments/profiles/validate', respond: () => ({ has_profile: true }) },
    ]);
    const { result } = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });

    await waitFor(() => expect(result.current.clientsLoaded).toBe(true));
    expect(result.current.clients).toEqual([]);
    expect(result.current.clientsError).toBe('Could not load clients.');
    expect(result.current.selectedClientId).toBe('');
  });

  it('keeps a client added inline in the shared list, and selects it', async () => {
    const { result } = await ready();

    set(result, (d) =>
      d.addClient({
        id: 'c-new',
        name: 'New Co',
        preferred_currency: 'GHS',
        default_payment_terms_days: 3,
      }),
    );

    expect(result.current.clients[0].id).toBe('c-new');
    expect(result.current.selectedClientId).toBe('c-new');
    expect(result.current.currency).toBe('GHS');
    expect(result.current.dueDate).toBe(addDays(result.current.issueDate, 3));
  });

  it('switches currency and due date when another client is chosen, and re-checks payment instructions', async () => {
    const { result, fetchMock } = await ready();

    set(result, (d) => d.handleClientChange('c-bob'));

    expect(result.current.currency).toBe('USD');
    expect(result.current.dueDate).toBe(addDays(result.current.issueDate, 7));

    await waitFor(() => expect(result.current.profileValidation).toMatchObject({ status: 'ready', has_profile: false }));
    expect(fetchMock.calls.some((c) => c.url === '/api/payments/profiles/validate/USD')).toBe(true);
  });

  it('moves the due date with the issue date, using the client\'s terms', async () => {
    const { result } = await ready();

    set(result, (d) => d.handleIssueDateChange('2026-12-20'));

    expect(result.current.dueDate).toBe('2027-01-19'); // 20 Dec + 30 days
  });
});

describe('useInvoiceDraft: payment-instruction check is never optimistic', () => {
  it('treats a failed check as unknown, not as "ready"', async () => {
    mockFetch([
      { match: 'GET /api/clients', respond: () => [ADA] },
      { match: 'GET /api/payments/profiles/validate', respond: () => json({ detail: 'Payments service down' }, 503) },
    ]);
    const { result } = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });

    await waitFor(() => expect(result.current.profileValidation.status).toBe('error'));
    expect(result.current.profileValidation).toMatchObject({ has_profile: false, message: 'Payments service down' });
  });

  it('ignores a slow answer that arrives after a newer one', async () => {
    let releaseFirst: (response: Response) => void = () => {};
    let calls = 0;

    mockFetch([
      { match: 'GET /api/clients', respond: () => [ADA] },
      {
        match: 'GET /api/payments/profiles/validate/NGN',
        respond: () => {
          calls += 1;
          return calls === 1
            ? new Promise<Response>((resolve) => (releaseFirst = resolve))
            : json({ has_profile: true, message: 'second answer' });
        },
      },
    ]);
    const { result } = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.clientsLoaded).toBe(true));

    await act(async () => {
      await result.current.refreshProfileValidation();
    });
    expect(result.current.profileValidation.message).toBe('second answer');

    await act(async () => releaseFirst(json({ has_profile: false, message: 'first, stale answer' })));

    expect(result.current.profileValidation.message).toBe('second answer');
  });
});

describe('useInvoiceDraft: totals', () => {
  it('adds up lines in minor units', async () => {
    const { result } = await ready();

    set(result, (d) => d.setItems([item({ quantity: 3, unit_price: '100.50' }), item({ unit_price: '49.99' })]));

    expect(result.current.subtotalMinor).toBe(30150 + 4999);
    expect(result.current.totalMinor).toBe(35149);
  });

  it('takes the discount off before tax', async () => {
    const { result } = await ready();

    set(result, (d) => {
      d.setItems([item({ unit_price: '1000' })]);
      d.setDiscountText('200');
      d.setTaxText('10');
    });

    expect(result.current.discountMinor).toBe(20_000);
    expect(result.current.taxMinor).toBe(8_000); // 10% of 800.00
    expect(result.current.totalMinor).toBe(88_000);
  });

  it('never goes below zero when the discount is bigger than the subtotal', async () => {
    const { result } = await ready();

    set(result, (d) => {
      d.setItems([item({ unit_price: '100' })]);
      d.setDiscountText('500');
      d.setTaxText('7.5');
    });

    expect(result.current.totalMinor).toBe(0);
    expect(result.current.taxMinor).toBe(0);
  });

  it('rounds tax half up, matching the server (regression: 200 kobo at 7.25% is 15, not 14)', async () => {
    const { result } = await ready();

    set(result, (d) => {
      d.setItems([item({ unit_price: '2' })]);
      d.setTaxText('7.25');
    });

    expect(result.current.taxMinor).toBe(15);
    expect(result.current.totalMinor).toBe(215);
  });

  it('uses 7.5% VAT correctly on a realistic invoice', async () => {
    const { result } = await ready();

    set(result, (d) => {
      d.setItems([item({ quantity: 2, unit_price: '617283.50' })]);
      d.setTaxText('7.5');
    });

    expect(result.current.subtotalMinor).toBe(123_456_700);
    expect(result.current.taxMinor).toBe(9_259_253);
    expect(result.current.totalMinor).toBe(132_715_953);
  });

  it('feeds the live preview with the same numbers', async () => {
    const { result } = await ready();

    set(result, (d) => {
      d.setItems([item({ description: '', unit_price: '10' })]);
      d.setTaxText('10');
    });

    expect(result.current.previewInvoice).toMatchObject({
      id: 'preview',
      client_name: 'Ada Ltd',
      currency: 'NGN',
      status: 'draft',
      subtotal_minor: 1000,
      tax_minor: 100,
      total_minor: 1100,
    });
    expect(result.current.previewInvoice.items[0].description).toBe('Line item'); // placeholder for a blank line
  });
});

describe('useInvoiceDraft: validation', () => {
  it('asks for a client first', async () => {
    mockFetch([
      { match: 'GET /api/clients', respond: () => [] },
      { match: 'GET /api/payments/profiles/validate', respond: () => ({ has_profile: true }) },
    ]);
    const { result } = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.clientsLoaded).toBe(true));

    expect(result.current.validate()).toBe('Pick a client first, or add one under Clients.');
  });

  it('needs a description on every line', async () => {
    const { result } = await ready();
    set(result, (d) => d.setItems([item(), item({ description: '   ' })]));

    expect(result.current.validate()).toBe('Give every line item a description.');
  });

  it('will not create a zero-value invoice', async () => {
    const { result } = await ready();
    set(result, (d) => d.setItems([item({ unit_price: '' })]));

    expect(result.current.validate()).toBe('The total is zero. Add a price to at least one line item.');
  });

  it('passes a complete draft', async () => {
    const { result } = await ready();
    set(result, (d) => d.setItems([item()]));

    expect(result.current.validate()).toBeNull();
  });
});

describe('useInvoiceDraft: saving', () => {
  it('does not call the server for an invalid draft, and says why', async () => {
    const { result, fetchMock } = await ready();
    set(result, (d) => d.setItems([item({ unit_price: '' })])); // described, but no price
    const before = fetchMock.calls.length;

    let id: string | null = 'unset';
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBeNull();
    expect(result.current.errorMsg).toBe('The total is zero. Add a price to at least one line item.');
    expect(fetchMock.calls).toHaveLength(before);
  });

  it('sends minor units, trimmed descriptions and the tax rate, and returns the new id', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/invoices', respond: () => json({ id: 'inv-9' }, 201) }]);

    set(result, (d) => {
      d.setItems([item({ description: '  Logo design  ', quantity: 2, unit_price: '1000.50' })]);
      d.setDiscountText('50');
      d.setTaxText('7.5');
      d.setNotes('Thanks!');
    });

    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBe('inv-9');

    const post = fetchMock.calls.find((c) => c.method === 'POST' && c.url === '/api/invoices')!;
    expect(post.init?.credentials).toBe('include');
    expect(JSON.parse(String(post.init?.body))).toEqual({
      client_id: 'c-ada',
      currency: 'NGN',
      issue_date: result.current.issueDate,
      due_date: result.current.dueDate,
      items: [{ description: 'Logo design', quantity: 2, unit_price_minor: 100_050 }],
      discount_minor: 5_000,
      tax_rate_percent: 7.5,
      notes: 'Thanks!',
    });
    expect(result.current.saving).toBe(false);
    expect(result.current.errorMsg).toBeNull();
  });

  it('shows the server\'s reason when saving fails, and keeps the draft', async () => {
    const { result } = await ready([
      { match: 'POST /api/invoices', respond: () => json({ detail: 'Plan limit reached' }, 402) },
    ]);
    set(result, (d) => d.setItems([item()]));

    let id: string | null = 'unset';
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBeNull();
    expect(result.current.errorMsg).toBe('Plan limit reached');
    expect(result.current.items).toHaveLength(1);
    expect(result.current.saving).toBe(false);
  });

  it('falls back to a plain message when the server gives no reason', async () => {
    const { result } = await ready([{ match: 'POST /api/invoices', respond: () => new Response('boom', { status: 500 }) }]);
    set(result, (d) => d.setItems([item()]));

    await act(async () => {
      await result.current.saveDraft();
    });

    expect(result.current.errorMsg).toBe('Failed to save draft invoice.');
  });
});

describe('useInvoiceDraft: save and issue', () => {
  it('creates the draft, then issues it, and does not send it', async () => {
    const { result, fetchMock } = await ready([
      { match: 'POST /api/invoices/inv-1/finalize', respond: () => json({}) },
      { match: 'POST /api/invoices', respond: () => json({ id: 'inv-1' }, 201) },
    ]);
    set(result, (d) => d.setItems([item()]));

    let outcome: Awaited<ReturnType<typeof result.current.saveAndIssue>> = null;
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toEqual({ id: 'inv-1', issued: true });

    const posts = fetchMock.calls.filter((c) => c.method === 'POST').map((c) => c.url);
    expect(posts).toEqual(['/api/invoices', '/api/invoices/inv-1/finalize']);
    expect(fetchMock.calls.some((c) => c.url.includes('/send'))).toBe(false);
  });

  it('keeps the saved draft when issuing fails, and tells the person plainly', async () => {
    const { result } = await ready([
      { match: 'POST /api/invoices/inv-1/finalize', respond: () => json({ detail: 'Client email missing' }, 422) },
      { match: 'POST /api/invoices', respond: () => json({ id: 'inv-1' }, 201) },
    ]);
    set(result, (d) => d.setItems([item()]));

    let outcome: Awaited<ReturnType<typeof result.current.saveAndIssue>> = null;
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toEqual({ id: 'inv-1', issued: false });
    expect(result.current.errorMsg).toBe('Saved as a draft, but it could not be issued. Client email missing');
    expect(result.current.saving).toBe(false);
  });

  it('does not try to issue anything when the draft could not be created', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/invoices', respond: () => json({ detail: 'nope' }, 500) }]);
    set(result, (d) => d.setItems([item()]));

    let outcome: unknown = 'unset';
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toBeNull();
    expect(fetchMock.calls.some((c) => c.url.includes('finalize'))).toBe(false);
  });

  it('reports "not issued" if the server saved the draft but returned no id', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/invoices', respond: () => json({}, 201) }]);
    set(result, (d) => d.setItems([item()]));

    let outcome: unknown = null;
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toEqual({ id: '', issued: false });
    expect(fetchMock.calls.some((c) => c.url.includes('finalize'))).toBe(false);
  });
});

