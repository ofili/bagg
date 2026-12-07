import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useInvoiceDetail } from '@/hooks/useInvoiceDetail';
import { shouldRetry } from '@/lib/query';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';

const wrap = (client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, retryDelay: 1, gcTime: 60_000 } } })) => ({
  client,
  wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
});

const invoiceRoutes = (id: string, over: Partial<Record<string, () => Response | object>> = {}): FetchRoute[] => [
  { match: new RegExp(`^GET /api/invoices/${id}$`), respond: over.invoice ?? (() => ({ id, invoice_number: `INV-${id}` })) },
  { match: `GET /api/invoices/${id}/status-events`, respond: () => [] },
  { match: `GET /api/invoices/${id}/claims`, respond: over.claims ?? (() => []) },
  { match: `GET /api/receipts?invoice_id=${id}`, respond: () => [] },
  { match: `GET /api/invoices/${id}/revisions`, respond: () => [] },
  { match: `GET /api/reminders/invoices/${id}`, respond: () => [] },
];

describe('useInvoiceDetail', () => {
  it('loads the invoice with its supporting lists', async () => {
    mockFetch(invoiceRoutes('a'));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail('a'), { wrapper });

    expect(result.current.loading).toBe(true);
    expect(result.current.invoice).toBeNull();

    await waitFor(() => expect(result.current.invoice?.invoice_number).toBe('INV-a'));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.claims).toEqual([]);
  });

  it('reports a missing invoice id without calling the server', () => {
    const fetchMock = mockFetch([]);
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail(undefined), { wrapper });

    expect(result.current.error).toBe('No invoice was specified.');
    expect(result.current.loading).toBe(false);
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('reports why an invoice could not be loaded, without retrying a 404', async () => {
    const fetchMock = mockFetch(invoiceRoutes('a', { invoice: () => json({ detail: 'Invoice not found.' }, 404) }));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail('a'), { wrapper });

    await waitFor(() => expect(result.current.error).toBe('Invoice not found.'));
    expect(result.current.loading).toBe(false);
    expect(fetchMock.calls.filter((c) => c.url === '/api/invoices/a')).toHaveLength(1);
  });

  it('never shows one invoice under another invoice\'s address', async () => {
    mockFetch([...invoiceRoutes('a'), ...invoiceRoutes('b')]);
    const { wrapper } = wrap();
    const { result, rerender } = renderHook(({ id }) => useInvoiceDetail(id), { wrapper, initialProps: { id: 'a' } });
    await waitFor(() => expect(result.current.invoice?.id).toBe('a'));

    rerender({ id: 'b' });

    expect(result.current.invoice).toBeNull(); // not invoice a's data
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.invoice?.id).toBe('b'));
  });

  it('paints a revisited invoice instantly, then re-checks it', async () => {
    const fetchMock = mockFetch(invoiceRoutes('a'));
    const { client, wrapper } = wrap();
    const first = renderHook(() => useInvoiceDetail('a'), { wrapper });
    await waitFor(() => expect(first.result.current.invoice).not.toBeNull());
    first.unmount();
    const before = fetchMock.calls.length;

    const second = renderHook(() => useInvoiceDetail('a'), { wrapper: wrap(client).wrapper });

    expect(second.result.current.invoice?.id).toBe('a');
    expect(second.result.current.loading).toBe(false);
    await waitFor(() => expect(fetchMock.calls.length).toBeGreaterThan(before));
  });

  it('reload() fetches the latest copy', async () => {
    let paid = 0;
    mockFetch(invoiceRoutes('a', { invoice: () => ({ id: 'a', invoice_number: 'INV-a', amount_paid_minor: paid }) }));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail('a'), { wrapper });
    await waitFor(() => expect(result.current.invoice?.amount_paid_minor).toBe(0));

    paid = 4_000_000;
    await act(async () => {
      await result.current.reload();
    });

    await waitFor(() => expect(result.current.invoice?.amount_paid_minor).toBe(4_000_000));
  });

  it('after a failed reload, still reports the error rather than quietly showing an old balance', async () => {
    let healthy = true;
    mockFetch(invoiceRoutes('a', { invoice: () => (healthy ? { id: 'a', invoice_number: 'INV-a' } : json({ detail: 'Down' }, 500)) }));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail('a'), { wrapper });
    await waitFor(() => expect(result.current.invoice).not.toBeNull());

    healthy = false;
    await act(async () => {
      await result.current.reload();
    });

    await waitFor(() => expect(result.current.error).toBe('Down'));
    expect(result.current.invoice?.id).toBe('a'); // last good copy is kept
  });

  it('exposes supporting-section errors without failing the invoice', async () => {
    mockFetch(invoiceRoutes('a', { claims: () => json({}, 500) }));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useInvoiceDetail('a'), { wrapper });

    await waitFor(() => expect(result.current.invoice).not.toBeNull());
    expect(result.current.claimsError).toBe('Payment claims could not be loaded.');
    expect(result.current.error).toBeNull();
  });
});
