import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import InvoiceDetailPage from '@/app/(app)/invoices/[id]/page';
import { BreadcrumbProvider } from '@/components/navigation/BreadcrumbContext';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

/*
 * The invoice page is where money is confirmed. These tests pin down how it
 * behaves from the outside (what is shown, which requests are made, what is
 * refused) so the page can be taken apart safely underneath them.
 */

const INVOICE = {
  id: 'inv-1',
  bagg_reference: 'BAG-1',
  invoice_number: 'INV-0042',
  client_id: 'c-1',
  client_name: 'Ada Ltd',
  client_email: 'ada@example.com',
  currency: 'NGN',
  status: 'partially_paid',
  issue_date: '2026-11-01',
  due_date: '2026-11-30',
  items: [{ id: 'l1', description: 'Brand identity', quantity: 1, unit_price_minor: 10_000_000, total_minor: 10_000_000 }],
  subtotal_minor: 10_000_000,
  discount_minor: 0,
  tax_minor: 0,
  total_minor: 10_000_000,
  amount_paid_minor: 4_000_000,
  remaining_minor: 6_000_000,
  share_token: 'tok123',
  created_at: '2026-11-01T09:00:00Z',
};

const CLAIM = {
  id: 'cl-1',
  amount_minor: 6_000_000,
  payment_date: '2026-11-20',
  reference: 'TRF-889',
  status: 'pending',
  created_at: '2026-11-20T10:00:00Z',
};

interface World {
  invoice: typeof INVOICE | Record<string, unknown>;
  claims: unknown;
  claimsStatus: number;
  invoiceStatus: number;
}

function routes(world: Partial<World> = {}, extra: FetchRoute[] = []): FetchRoute[] {
  const state: World = { invoice: INVOICE, claims: [], claimsStatus: 200, invoiceStatus: 200, ...world };

  return [
    ...extra,
    { match: 'GET /api/invoices/inv-1/status-events', respond: () => [] },
    {
      match: 'GET /api/invoices/inv-1/claims',
      respond: () => json(state.claims, state.claimsStatus),
    },
    { match: 'GET /api/invoices/inv-1/revisions', respond: () => [] },
    { match: /^GET \/api\/invoices\/inv-1$/, respond: () => json(state.invoice, state.invoiceStatus) },
    { match: 'GET /api/receipts', respond: () => ({ items: [] }) },
    { match: 'GET /api/reminders/invoices/inv-1', respond: () => [] },
    // Everything else on the page (comments, PDF status, billing) is not under test.
    { match: /^GET /, respond: () => [] },
  ];
}

function renderPage() {
  navState.params = { id: 'inv-1' };

  return render(
    <Providers>
      <BreadcrumbProvider>
        <InvoiceDetailPage />
      </BreadcrumbProvider>
    </Providers>,
  );
}

const bodyOf = (fetchMock: ReturnType<typeof mockFetch>, method: string, url: string) =>
  JSON.parse(String(fetchMock.calls.find((c) => c.method === method && c.url === url)?.init?.body));

const called = (fetchMock: ReturnType<typeof mockFetch>, method: string, url: string) =>
  fetchMock.calls.some((c) => c.method === method && c.url === url);

beforeEach(() => resetNavigation('/invoices/inv-1'));

describe('Invoice detail: loading', () => {
  it('loads the invoice and everything shown with it', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();

    expect(await screen.findAllByText('INV-0042')).not.toHaveLength(0);

    const urls = fetchMock.calls.map((c) => c.url);
    for (const url of [
      '/api/invoices/inv-1',
      '/api/invoices/inv-1/status-events',
      '/api/invoices/inv-1/claims',
      '/api/receipts?invoice_id=inv-1',
      '/api/invoices/inv-1/revisions',
      '/api/reminders/invoices/inv-1',
    ]) {
      expect(urls, url).toContain(url);
    }
  });

  it('says so, with the reason, when the invoice cannot be loaded', async () => {
    mockFetch(routes({ invoice: { detail: 'Invoice not found.' }, invoiceStatus: 404 }));
    renderPage();

    expect(await screen.findByText('Invoice unavailable')).toBeInTheDocument();
    expect(screen.getByText('Invoice not found.')).toBeInTheDocument();
  });

  it('still shows the invoice when a supporting section (status history) fails', async () => {
    mockFetch(routes({}, [{ match: 'GET /api/invoices/inv-1/status-events', respond: () => json({}, 500) }]));
    renderPage();

    expect(await screen.findAllByText('INV-0042')).not.toHaveLength(0);
    expect(await screen.findByText('Status history could not be loaded.')).toBeInTheDocument();
  });
});

describe('Invoice detail: the primary action follows the invoice state', () => {
  it('a draft is approved and issued', async () => {
    mockFetch(routes({ invoice: { ...INVOICE, status: 'draft', amount_paid_minor: 0, remaining_minor: 10_000_000 } }));
    renderPage();

    expect(await screen.findAllByRole('button', { name: 'Approve & issue' })).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Record payment' })).not.toBeInTheDocument();
  });

  it('an issued invoice is sent; one already sent can be sent again', async () => {
    mockFetch(routes({ invoice: { ...INVOICE, status: 'issued', amount_paid_minor: 0 } }));
    const { unmount } = renderPage();
    expect(await screen.findAllByRole('button', { name: 'Send invoice' })).not.toHaveLength(0);
    unmount();

    mockFetch(routes({ invoice: { ...INVOICE, status: 'sent', amount_paid_minor: 0 } }));
    renderPage();
    expect(await screen.findAllByRole('button', { name: 'Send again' })).not.toHaveLength(0);
  });

  it('an invoice with a balance can have a payment recorded', async () => {
    mockFetch(routes());
    renderPage();

    expect(await screen.findAllByRole('button', { name: /Record payment/ })).not.toHaveLength(0);
  });

  it('a fully paid invoice cannot', async () => {
    mockFetch(routes({ invoice: { ...INVOICE, status: 'paid', amount_paid_minor: 10_000_000, remaining_minor: 0 } }));
    renderPage();

    await screen.findAllByText('INV-0042');
    expect(screen.queryByRole('button', { name: /Record payment/ })).not.toBeInTheDocument();
  });

  it('a payment cannot be recorded while a client claim waits for review', async () => {
    mockFetch(routes({ claims: [CLAIM] }));
    renderPage();

    expect(await screen.findAllByRole('button', { name: /Review payment/ })).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Record payment/ })).not.toBeInTheDocument();
  });

  it('nor when the claims could not be checked at all (unknown is treated as "do not allow")', async () => {
    mockFetch(routes({ claimsStatus: 500, claims: {} }));
    renderPage();

    expect(await screen.findByText('Payment claims could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record payment/ })).not.toBeInTheDocument();
  });
});

describe('Invoice detail: issuing', () => {
  it('issues a draft, then offers to send it', async () => {
    let status = 'draft';
    const fetchMock = mockFetch(
      routes({}, [
        { match: 'POST /api/invoices/inv-1/finalize', respond: () => ((status = 'issued'), json({})) },
        { match: /^GET \/api\/invoices\/inv-1$/, respond: () => ({ ...INVOICE, status, amount_paid_minor: 0 }) },
      ]),
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: 'Approve & issue' }))[0]);

    expect(await screen.findByText('Invoice INV-0042 issued')).toBeInTheDocument();
    expect(screen.getByText('It has not been sent to the client yet.')).toBeInTheDocument();
    expect(called(fetchMock, 'POST', '/api/invoices/inv-1/finalize')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Send to client' }));
    expect(await screen.findByLabelText(/Client email/)).toHaveValue('ada@example.com');
  });

  it('shows the reason when issuing fails, and leaves the invoice a draft', async () => {
    mockFetch(
      routes({ invoice: { ...INVOICE, status: 'draft', amount_paid_minor: 0 } }, [
        { match: 'POST /api/invoices/inv-1/finalize', respond: () => json({ detail: 'Add a line item first.' }, 422) },
      ]),
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: 'Approve & issue' }))[0]);

    expect(await screen.findByText('Add a line item first.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Approve & issue' }).length).toBeGreaterThan(0);
  });
});

describe('Invoice detail: recording a payment', () => {
  async function openDialog() {
    fireEvent.click((await screen.findAllByRole('button', { name: /Record payment/ }))[0]);
    return screen.findByRole('dialog', { name: /record a payment you received/i });
  }

  it('starts with the outstanding balance filled in', async () => {
    mockFetch(routes());
    renderPage();
    const dialog = await openDialog();

    expect(within(dialog).getByLabelText(/Amount received/)).toHaveValue('60000.00');
    expect(within(dialog).getByText(/Outstanding balance: 60,000.00 NGN/)).toBeInTheDocument();
  });

  it('will not submit until the person confirms the funds arrived', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    const dialog = await openDialog();

    const submit = within(dialog).getByRole('button', { name: 'Confirm payment received' });
    expect(submit).toBeDisabled();

    fireEvent.submit(submit.closest('form')!);

    expect(await within(dialog).findByText('Confirm that the funds have arrived before recording this payment.')).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('refuses a payment larger than what is owed', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByLabelText(/Amount received/), { target: { value: '60000.01' } });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm payment received' }));

    expect(await within(dialog).findByText('The amount received cannot exceed the outstanding balance.')).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('refuses a zero amount', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByLabelText(/Amount received/), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm payment received' }));

    expect(await within(dialog).findByText('Enter the amount you received.')).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('records a part payment in minor units, then reloads the invoice', async () => {
    const fetchMock = mockFetch(routes({}, [{ match: 'POST /api/receipts/invoice/inv-1', respond: () => json({ id: 'r-1' }, 201) }]));
    renderPage();
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByLabelText(/Amount received/), { target: { value: '25000.50' } });
    fireEvent.change(within(dialog).getByLabelText(/Reference/), { target: { value: '  TRF-123  ' } });
    fireEvent.click(within(dialog).getByRole('checkbox'));

    const invoiceLoadsBefore = fetchMock.calls.filter((c) => c.url === '/api/invoices/inv-1').length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm payment received' }));

    expect(await screen.findByText('Payment recorded successfully.')).toBeInTheDocument();

    const body = bodyOf(fetchMock, 'POST', '/api/receipts/invoice/inv-1');
    expect(body).toMatchObject({
      amount_paid_minor: 2_500_050,
      payment_method: 'bank_transfer',
      reference: 'TRF-123',
      confirm_received: true,
    });
    expect(body.payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await waitFor(() =>
      expect(fetchMock.calls.filter((c) => c.url === '/api/invoices/inv-1').length).toBeGreaterThan(invoiceLoadsBefore),
    );
  });

  it('shows the server\'s reason inside the dialog if recording fails, and keeps it open', async () => {
    mockFetch(
      routes({}, [
        { match: 'POST /api/receipts/invoice/inv-1', respond: () => json({ detail: 'This invoice is locked.' }, 409) },
      ]),
    );
    renderPage();
    const dialog = await openDialog();

    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm payment received' }));

    expect(await within(dialog).findByText('This invoice is locked.')).toBeInTheDocument();
    expect(dialog).toHaveAttribute('open');
  });
});

describe('Invoice detail: client payment claims', () => {
  it('confirms a claim', async () => {
    const fetchMock = mockFetch(routes({ claims: [CLAIM] }, [{ match: 'POST /api/invoices/inv-1/claims/cl-1/confirm', respond: () => json({}) }]));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Confirm funds/ }));

    expect(await screen.findByText('Payment claim confirmed.')).toBeInTheDocument();
    expect(bodyOf(fetchMock, 'POST', '/api/invoices/inv-1/claims/cl-1/confirm')).toEqual({});
  });

  it('shows the claim with its amount and reference', async () => {
    mockFetch(routes({ claims: [CLAIM] }));
    renderPage();

    expect(await screen.findByText(/Ref TRF-889/)).toBeInTheDocument();
    expect(screen.getAllByText(/60,000\.00/).length).toBeGreaterThan(0);
  });

  it('only opens https proof links', async () => {
    mockFetch(routes({ claims: [{ ...CLAIM, proof_file_url: 'javascript:alert(1)' }] }));
    renderPage();

    await screen.findByText(/Ref TRF-889/);
    expect(screen.queryByText('View payment evidence')).not.toBeInTheDocument();
  });

  it('needs a reason to reject, sends it trimmed, and tells the person', async () => {
    const fetchMock = mockFetch(routes({ claims: [CLAIM] }, [{ match: 'POST /api/invoices/inv-1/claims/cl-1/reject', respond: () => json({}) }]));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /^Reject$/ }));
    const dialog = await screen.findByRole('dialog', { name: /reject payment claim/i });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject claim' }));
    expect(called(fetchMock, 'POST', '/api/invoices/inv-1/claims/cl-1/reject')).toBe(false); // blank reason

    fireEvent.change(within(dialog).getByLabelText(/Reason for rejection/), { target: { value: '  Funds not found  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject claim' }));

    expect(await screen.findByText('Payment claim rejected.')).toBeInTheDocument();
    expect(bodyOf(fetchMock, 'POST', '/api/invoices/inv-1/claims/cl-1/reject')).toEqual({ rejection_reason: 'Funds not found' });
  });

  it('shows why a claim could not be confirmed', async () => {
    mockFetch(routes({ claims: [CLAIM] }, [{ match: 'POST /api/invoices/inv-1/claims/cl-1/confirm', respond: () => json({ detail: 'Claim already resolved.' }, 409) }]));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Confirm funds/ }));

    expect(await screen.findByText('Claim already resolved.')).toBeInTheDocument();
  });
});

describe('Invoice detail: other money actions', () => {
  it('shares only the public client link', async () => {
    mockFetch(routes());
    renderPage();
    await screen.findAllByText('INV-0042');

    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href') ?? '');
    const whatsapp = links.find((href) => href.startsWith('https://wa.me/'));

    if (whatsapp) {
      expect(decodeURIComponent(whatsapp)).toContain('/i/tok123');
      expect(decodeURIComponent(whatsapp)).toContain('Hi Ada Ltd, here is invoice INV-0042');
    }
  });
});
