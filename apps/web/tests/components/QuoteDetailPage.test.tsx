import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import QuoteDetailPage from '@/app/(app)/quotes/[id]/page';
import { BreadcrumbProvider } from '@/components/navigation/BreadcrumbContext';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation, router } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

/*
 * Pins down how the quote page behaves from the outside, so it can be taken
 * apart underneath without changing what people see or what is sent.
 */

const QUOTE = {
  id: 'q-1',
  bagg_reference: 'BAG-Q1',
  quote_number: 'QUO-0007',
  workspace_id: 'w-1',
  client_id: 'c-1',
  client_name: 'Ada Ltd',
  client_email: 'ada@example.com',
  sequence_number: 7,
  version: 1,
  currency: 'NGN',
  status: 'draft',
  is_expired: false,
  issue_date: '2026-11-01',
  expires_at: '2026-12-01',
  items: [{ id: 'l1', position: 1, description: 'Brand identity', quantity: 2, unit_price_minor: 5_000_000, total_minor: 10_000_000 }],
  subtotal_minor: 10_000_000,
  discount_minor: 0,
  tax_rate_percent: 7.5,
  tax_minor: 750_000,
  total_minor: 10_750_000,
  wht_rate_percent: 5,
  wht_minor: 500_000,
  net_payable_minor: 10_250_000,
  deposit_percentage: 40,
  deposit_amount_minor: 4_100_000,
  notes: 'Thanks',
  share_token: 'qtok',
  share_url: 'https://app.bagg.test/q/qtok',
  created_at: '2026-11-01T09:00:00Z',
  updated_at: '2026-11-01T09:00:00Z',
};

function routes(quote: Record<string, unknown> = QUOTE, extra: FetchRoute[] = []): FetchRoute[] {
  return [
    ...extra,
    { match: /^GET \/api\/quotes\/q-1$/, respond: () => quote },
    { match: 'GET /api/quotes/q-1/revisions', respond: () => [] },
    { match: 'GET /api/clients', respond: () => [{ id: 'c-1', name: 'Ada Ltd' }, { id: 'c-2', name: 'Bob Inc' }] },
    { match: /^GET /, respond: () => [] },
  ];
}

function renderPage(client?: QueryClient) {
  navState.params = { id: 'q-1' };

  return render(
    <Providers client={client}>
      <BreadcrumbProvider>
        <QuoteDetailPage />
      </BreadcrumbProvider>
    </Providers>,
  );
}

async function openQuoteActions() {
  fireEvent.click(
    (await screen.findAllByRole('button', { name: /More quote actions/ }))[0],
  );
}

const bodyOf = (fetchMock: ReturnType<typeof mockFetch>, method: string, url: string) =>
  JSON.parse(String(fetchMock.calls.find((c) => c.method === method && c.url === url)?.init?.body));

const called = (fetchMock: ReturnType<typeof mockFetch>, method: string, url: string) =>
  fetchMock.calls.some((c) => c.method === method && c.url === url);

beforeEach(() => {
  resetNavigation('/quotes/q-1');
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
});

describe('Quote detail: loading', () => {
  it('loads the quote and its revisions', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();

    expect(await screen.findAllByText('QUO-0007')).not.toHaveLength(0);
    expect(called(fetchMock, 'GET', '/api/quotes/q-1')).toBe(true);
    expect(called(fetchMock, 'GET', '/api/quotes/q-1/revisions')).toBe(true);
  });

  it('says why a quote could not be loaded, and offers a way back', async () => {
    mockFetch(routes(QUOTE, [{ match: /^GET \/api\/quotes\/q-1$/, respond: () => json({ detail: 'Quote not found.' }, 404) }]));
    renderPage();

    expect(await screen.findByText('Quote unavailable')).toBeInTheDocument();
    expect(screen.getByText('Quote not found.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to quotes/ })).toHaveAttribute('href', '/quotes');
  });

  it('still shows the quote when the revisions list is unavailable', async () => {
    mockFetch(routes(QUOTE, [{ match: 'GET /api/quotes/q-1/revisions', respond: () => json({}, 404) }]));
    renderPage();

    expect(await screen.findAllByText('QUO-0007')).not.toHaveLength(0);
  });
});

describe('Quote detail: the actions follow the quote state', () => {
  it('a draft can be edited and approved', async () => {
    mockFetch(routes());
    renderPage();

    await openQuoteActions();
    expect(screen.getAllByRole('button', { name: /Approve & issue/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /Edit draft/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Convert to invoice/ })).not.toBeInTheDocument();
  });

  it('an issued quote can be shared or revised, not edited in place', async () => {
    mockFetch(routes({ ...QUOTE, status: 'issued' }));
    renderPage();

    expect(await screen.findAllByRole('button', { name: /Copy share link/ })).not.toHaveLength(0);
    await openQuoteActions();
    expect(screen.getAllByRole('button', { name: /Create revision/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Edit draft/ })).not.toBeInTheDocument();
  });

  it('an accepted quote can be turned into an invoice', async () => {
    mockFetch(routes({ ...QUOTE, status: 'accepted', accepted_at: '2026-11-10T10:00:00Z' }));
    renderPage();

    expect(await screen.findAllByRole('button', { name: /Convert to invoice/ })).not.toHaveLength(0);
  });
});

describe('Quote detail: approving and issuing', () => {
  it('asks first, then issues without sending', async () => {
    const fetchMock = mockFetch(routes(QUOTE, [{ match: 'POST /api/quotes/q-1/finalize', respond: () => json({}) }]));
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Approve & issue/ }))[0]);
    const dialog = await screen.findByRole('dialog', { name: /Approve and issue quote/ });

    expect(called(fetchMock, 'POST', '/api/quotes/q-1/finalize')).toBe(false); // nothing yet
    fireEvent.click(within(dialog).getByRole('button', { name: /Confirm & issue/ }));

    expect(await screen.findByText('Quote issued. It has not been sent to the client.')).toBeInTheDocument();
    expect(called(fetchMock, 'POST', '/api/quotes/q-1/finalize')).toBe(true);
    expect(fetchMock.calls.some((c) => c.url.endsWith('/send'))).toBe(false);
  });

  it('cancelling sends nothing', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Approve & issue/ }))[0]);
    const dialog = await screen.findByRole('dialog', { name: /Approve and issue quote/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows the reason when issuing fails', async () => {
    mockFetch(routes(QUOTE, [{ match: 'POST /api/quotes/q-1/finalize', respond: () => json({ detail: 'Add a line item first.' }, 422) }]));
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Approve & issue/ }))[0]);
    fireEvent.click(within(await screen.findByRole('dialog', { name: /Approve and issue quote/ })).getByRole('button', { name: /Confirm & issue/ }));

    expect(await screen.findByText('Add a line item first.')).toBeInTheDocument();
  });
});

describe('Quote detail: sharing', () => {
  it('prepares the link and copies it to the clipboard, without emailing', async () => {
    const fetchMock = mockFetch(
      routes({ ...QUOTE, status: 'issued' }, [{ match: 'POST /api/quotes/q-1/send', respond: () => ({ share_url: 'https://app.bagg.test/q/qtok' }) }]),
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Copy share link/ }))[0]);

    expect(await screen.findByText('Quote link copied. Share it with your client.')).toBeInTheDocument();
    expect(bodyOf(fetchMock, 'POST', '/api/quotes/q-1/send')).toEqual({ send_email: false });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://app.bagg.test/q/qtok');
  });

  it('offers an upgrade instead of an error when the plan allowance is used up', async () => {
    mockFetch(routes({ ...QUOTE, status: 'issued' }, [{ match: 'POST /api/quotes/q-1/send', respond: () => json({ detail: 'Plan limit' }, 402) }]));
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Copy share link/ }))[0]);

    await waitFor(() => expect(screen.queryByText('Plan limit')).not.toBeInTheDocument());
    expect(screen.queryByText(/Could not prepare/)).not.toBeInTheDocument();
  });

  it('shows why sharing failed', async () => {
    mockFetch(routes({ ...QUOTE, status: 'issued' }, [{ match: 'POST /api/quotes/q-1/send', respond: () => json({ detail: 'Mail down.' }, 502) }]));
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Copy share link/ }))[0]);

    expect(await screen.findByText('Mail down.')).toBeInTheDocument();
  });
});

describe('Quote detail: converting to an invoice', () => {
  it('converts, tells the person, and opens the new invoice', async () => {
    mockFetch(
      routes({ ...QUOTE, status: 'accepted', accepted_at: '2026-11-10T10:00:00Z' }, [
        { match: 'POST /api/quotes/q-1/convert', respond: () => ({ id: 'inv-9', invoice_number: 'INV-0099' }) },
      ]),
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Convert to invoice/ }))[0]);

    expect(await screen.findByText('Quote QUO-0007 converted to invoice INV-0099.')).toBeInTheDocument();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/invoices/inv-9'));
  });

  it('shows why a conversion failed and stays on the quote', async () => {
    mockFetch(
      routes({ ...QUOTE, status: 'accepted', accepted_at: '2026-11-10T10:00:00Z' }, [
        { match: 'POST /api/quotes/q-1/convert', respond: () => json({ detail: 'Already converted.' }, 409) },
      ]),
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: /Convert to invoice/ }))[0]);

    expect(await screen.findByText('Already converted.')).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('Quote detail: editing a draft', () => {
  async function startEditing() {
    await openQuoteActions();
    fireEvent.click(screen.getAllByRole('button', { name: /Edit draft/ })[0]);
    return screen.findByLabelText(/^Tax rate/);
  }

  it('fills the form from the quote', async () => {
    mockFetch(routes());
    renderPage();
    const tax = await startEditing();

    expect(tax).toHaveValue(7.5); // number inputs report numbers
    expect(screen.getByLabelText(/^Withholding tax rate/)).toHaveValue(5);
    expect(screen.getByLabelText(/^Deposit/)).toHaveValue(40);
    expect(screen.getByLabelText(/^Unit price/)).toHaveValue('50000.00');
  });

  it('saves the changes in minor units and tells the person', async () => {
    const fetchMock = mockFetch(routes(QUOTE, [{ match: 'PATCH /api/quotes/q-1', respond: () => ({ ...QUOTE, tax_rate_percent: 10 }) }]));
    renderPage();
    const tax = await startEditing();

    fireEvent.change(tax, { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/^Unit price/), { target: { value: '60000.50' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save draft' })[0]);

    expect(await screen.findByText('Draft quote saved.')).toBeInTheDocument();
    expect(bodyOf(fetchMock, 'PATCH', '/api/quotes/q-1')).toMatchObject({
      client_id: 'c-1',
      currency: 'NGN',
      issue_date: '2026-11-01',
      expires_at: '2026-12-01',
      items: [{ description: 'Brand identity', quantity: 2, unit_price_minor: 6_000_050 }],
      discount_minor: 0,
      tax_rate_percent: 10,
      wht_rate_percent: 5,
      deposit_percentage: 40,
      notes: 'Thanks',
    });
  });

  it('will not save an invalid tax rate, and says so without calling the server', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    const tax = await startEditing();

    fireEvent.change(tax, { target: { value: '150' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save draft' })[0]);

    expect(await screen.findByText('Tax rate must be between 0 and 100.')).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('will not save an expiry date before the issue date', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    await startEditing();

    fireEvent.change(screen.getByLabelText(/^Expiry date/), { target: { value: '2026-10-01' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save draft' })[0]);

    expect(await screen.findByText('Expiry date cannot be before the issue date.')).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('cancel puts the original values back', async () => {
    mockFetch(routes());
    renderPage();
    const tax = await startEditing();

    fireEvent.change(tax, { target: { value: '99' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    await openQuoteActions();
    fireEvent.click(screen.getAllByRole('button', { name: /Edit draft/ })[0]);

    expect(await screen.findByLabelText(/^Tax rate/)).toHaveValue(7.5);
  });

  it('shows the reason when saving fails and keeps the form open', async () => {
    mockFetch(routes(QUOTE, [{ match: 'PATCH /api/quotes/q-1', respond: () => json({ detail: 'Quote is locked.' }, 409) }]));
    renderPage();
    await startEditing();

    fireEvent.click(screen.getAllByRole('button', { name: 'Save draft' })[0]);

    expect(await screen.findByText('Quote is locked.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Tax rate/)).toBeInTheDocument();
  });
});

describe('Quote detail: revising an issued quote', () => {
  it('creates a revision with the reason, leaving the issued version alone', async () => {
    const fetchMock = mockFetch(
      routes({ ...QUOTE, status: 'issued' }, [{ match: 'POST /api/quotes/q-1/revise', respond: () => ({ ...QUOTE, status: 'draft', version: 2 }) }]),
    );
    renderPage();

    await openQuoteActions();
    fireEvent.click(screen.getAllByRole('button', { name: /Create revision/ })[0]);
    fireEvent.change(await screen.findByLabelText(/^Reason for revision/), { target: { value: '  Scope grew  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save revision draft' })[0]);

    expect(await screen.findByText(/Revision created for quote QUO-0007/)).toBeInTheDocument();
    expect(bodyOf(fetchMock, 'POST', '/api/quotes/q-1/revise')).toMatchObject({ reason: 'Scope grew', tax_rate_percent: 7.5 });
    expect(fetchMock.calls.some((c) => c.method === 'PATCH')).toBe(false); // never edits the issued quote in place
  });
});

describe('Quote detail: a refresh in the background never costs someone their edits', () => {
  it('keeps what is being typed when the quote is refreshed underneath', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Each load returns a changed quote (as if saved elsewhere), so the data really differs.
    let loads = 0;
    const fetchMock = mockFetch(
      routes(QUOTE, [
        {
          match: /^GET \/api\/quotes\/q-1$/,
          respond: () => ({ ...QUOTE, updated_at: `2026-11-0${++loads + 1}T09:00:00Z`, tax_rate_percent: 7.5 + loads }),
        },
      ]),
    );
    renderPage(client);

    await openQuoteActions();
    fireEvent.click(screen.getAllByRole('button', { name: /Edit draft/ })[0]);
    fireEvent.change(await screen.findByLabelText(/^Tax rate/), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText(/^Note for your client/), { target: { value: 'Typed but not saved' } });

    const loadsBefore = fetchMock.calls.filter((c) => c.url === '/api/quotes/q-1').length;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['quote', 'q-1'] }); // like coming back to the tab
    });
    await waitFor(() => expect(fetchMock.calls.filter((c) => c.url === '/api/quotes/q-1').length).toBeGreaterThan(loadsBefore));

    expect(screen.getByLabelText(/^Tax rate/)).toHaveValue(12);
    expect(screen.getByLabelText(/^Note for your client/)).toHaveValue('Typed but not saved');
  });

  it('does not blank the page while it reloads after a save', async () => {
    mockFetch(routes(QUOTE, [{ match: 'PATCH /api/quotes/q-1', respond: () => QUOTE }]));
    renderPage();

    await openQuoteActions();
    fireEvent.click(screen.getAllByRole('button', { name: /Edit draft/ })[0]);
    await screen.findByLabelText(/^Tax rate/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Save draft' })[0]);

    await screen.findByText('Draft quote saved.');
    expect(screen.getAllByText('QUO-0007').length).toBeGreaterThan(0);
  });
});
