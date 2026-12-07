import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useQuoteDetail } from '@/hooks/useQuoteDetail';
import { shouldRetry } from '@/lib/query';
import type { QuoteDetail } from '@/lib/quote-detail';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';

const wrap = (client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, retryDelay: 1, gcTime: 60_000 } } })) => ({
  client,
  wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
});

const routes = (id: string, quote: () => Response | object = () => ({ id, quote_number: `QUO-${id}` })): FetchRoute[] => [
  { match: new RegExp(`^GET /api/quotes/${id}$`), respond: quote },
  { match: `GET /api/quotes/${id}/revisions`, respond: () => [{ id: 'rev-1' }] },
];

describe('useQuoteDetail', () => {
  it('loads the quote and its revisions', async () => {
    mockFetch(routes('a'));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail('a'), { wrapper });

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.quote?.quote_number).toBe('QUO-a'));
    expect(result.current.revisions).toEqual([{ id: 'rev-1' }]);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('reports why a quote could not be loaded, without retrying a 404', async () => {
    const fetchMock = mockFetch(routes('a', () => json({ detail: 'Quote not found.' }, 404)));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail('a'), { wrapper });

    await waitFor(() => expect(result.current.error).toBe('Quote not found.'));
    expect(result.current.loading).toBe(false);
    expect(fetchMock.calls.filter((c) => c.url === '/api/quotes/a')).toHaveLength(1);
  });

  it('does not call the server without an id', () => {
    const fetchMock = mockFetch([]);
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail(undefined), { wrapper });

    expect(result.current.loading).toBe(false);
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('keeps each quote under its own address', async () => {
    mockFetch([...routes('a'), ...routes('b')]);
    const { wrapper } = wrap();
    const { result, rerender } = renderHook(({ id }) => useQuoteDetail(id), { wrapper, initialProps: { id: 'a' } });
    await waitFor(() => expect(result.current.quote?.id).toBe('a'));

    rerender({ id: 'b' });

    expect(result.current.quote).toBeNull();
    await waitFor(() => expect(result.current.quote?.id).toBe('b'));
  });

  it('does not swap the page for a spinner when it reloads after a save', async () => {
    let version = 1;
    mockFetch(routes('a', () => ({ id: 'a', quote_number: 'QUO-a', version })));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail('a'), { wrapper });
    await waitFor(() => expect(result.current.quote?.version).toBe(1));

    version = 2;
    const seenLoading: boolean[] = [];
    await act(async () => {
      const reloading = result.current.reload();
      seenLoading.push(result.current.loading);
      await reloading;
    });

    await waitFor(() => expect(result.current.quote?.version).toBe(2));
    expect(seenLoading).toEqual([false]);
  });

  it('shows a saved quote straight away, before the reload finishes', async () => {
    mockFetch(routes('a', () => ({ id: 'a', quote_number: 'QUO-a', notes: 'old' })));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail('a'), { wrapper });
    await waitFor(() => expect(result.current.quote).not.toBeNull());

    act(() => result.current.setQuote({ id: 'a', quote_number: 'QUO-a', notes: 'new' } as unknown as QuoteDetail));

    await waitFor(() => expect((result.current.quote as unknown as { notes: string }).notes).toBe('new'));
    expect(result.current.revisions).toEqual([{ id: 'rev-1' }]); // the rest is kept
  });

  it('does nothing if a save lands before the quote has loaded', () => {
    mockFetch(routes('a'));
    const { wrapper } = wrap();
    const { result } = renderHook(() => useQuoteDetail('a'), { wrapper });

    expect(() => act(() => result.current.setQuote({ id: 'a' } as QuoteDetail))).not.toThrow();
    expect(result.current.quote).toBeNull();
  });
});
