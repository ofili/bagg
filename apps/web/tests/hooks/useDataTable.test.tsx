import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDataTable } from '@/hooks/useDataTable';
import { shouldRetry } from '@/lib/query';

import { json, mockFetch } from '../helpers/fetch';

type Row = { id: string };

const pageOf = (n: number, total_pages = 3) => ({
  items: [{ id: `row-${n}` }],
  total: 60,
  page: n,
  per_page: 20,
  total_pages,
});

function setup(client?: QueryClient) {
  const queryClient =
    client ??
    new QueryClient({
      // Same policy as the app, with instant retries so failure tests are quick.
      defaultOptions: { queries: { staleTime: 0, retry: shouldRetry, retryDelay: 1, gcTime: 60_000 } },
    });

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  return { queryClient, wrapper };
}

const hook = (wrapper: ReturnType<typeof setup>['wrapper'], config: Parameters<typeof useDataTable>[0] = { endpoint: '/invoices' }) =>
  renderHook(() => useDataTable<Row>(config), { wrapper });

const lastUrl = (fetchMock: ReturnType<typeof mockFetch>) => fetchMock.calls.at(-1)!.url;

afterEach(() => onlineManager.setOnline(true));

describe('useDataTable: loading', () => {
  it('starts loading, then exposes the data', async () => {
    mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();

    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('asks the server for the first page, newest first, with sorted parameters', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());

    expect(lastUrl(fetchMock)).toBe('/api/invoices?page=1&per_page=20&sort_by=created_at&sort_order=desc');
  });

  it('honours custom defaults and extra parameters', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/quotes', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper, {
      endpoint: '/quotes',
      defaultSortBy: 'sequence_number',
      defaultSortOrder: 'asc',
      defaultPerPage: 5,
      extraParams: { status: 'overdue' },
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());

    expect(lastUrl(fetchMock)).toBe('/api/quotes?page=1&per_page=5&sort_by=sequence_number&sort_order=asc&status=overdue');
  });

  it('does not refetch in a loop when the caller passes a fresh extraParams object every render', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper, { endpoint: '/invoices', extraParams: { status: 'overdue' } });
    await waitFor(() => expect(result.current.data).not.toBeNull());

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetchMock.calls).toHaveLength(1);
  });
});

describe('useDataTable: caching', () => {
  it('paints the last result at once on return, then re-checks it so numbers are never stale', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { queryClient, wrapper } = setup();

    const first = hook(wrapper);
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();
    const before = fetchMock.calls.length;

    const second = hook(setup(queryClient).wrapper);

    expect(second.result.current.data?.items[0].id).toBe('row-1'); // instant
    expect(second.result.current.loading).toBe(false); // no skeleton flash
    await waitFor(() => expect(fetchMock.calls.length).toBeGreaterThan(before)); // and it re-checked
  });

  it('keeps separate results for different filters', async () => {
    mockFetch([
      { match: /status=paid/, respond: () => ({ ...pageOf(1), items: [{ id: 'paid-row' }] }) },
      { match: 'GET /api/invoices', respond: () => pageOf(1) },
    ]);
    const { queryClient, wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));

    act(() => result.current.setFilter('status', 'paid'));
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('paid-row'));

    expect(queryClient.getQueryCache().getAll()).toHaveLength(2);
  });
});

describe('useDataTable: changing the view', () => {
  it('keeps the previous rows on screen while the next page loads', async () => {
    let release: (value: Response) => void = () => {};
    mockFetch([
      {
        match: /[?&]page=2&/,
        respond: () => new Promise<Response>((resolve) => (release = resolve)),
      },
      { match: 'GET /api/invoices', respond: () => pageOf(1) },
    ]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));

    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.refreshing).toBe(true));

    expect(result.current.loading).toBe(false); // not a blank table
    expect(result.current.data?.items[0].id).toBe('row-1');
    expect(result.current.page).toBe(2);

    await act(async () => release(json(pageOf(2))));
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-2'));
    expect(result.current.refreshing).toBe(false);
  });

  it('goes back to page 1 when search, filters or page size change', async () => {
    mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());

    act(() => result.current.setPage(3));
    act(() => result.current.setFilter('status', 'paid'));
    expect(result.current.page).toBe(1);

    act(() => result.current.setPage(3));
    act(() => result.current.setPerPage(50));
    expect(result.current.page).toBe(1);
    expect(result.current.perPage).toBe(50);

    act(() => result.current.setPage(3));
    act(() => result.current.setSearch('ada'));
    expect(result.current.page).toBe(1);
  });

  it('searches once typing pauses, not on every keystroke', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());
    const before = fetchMock.calls.length;

    act(() => result.current.setSearch('a'));
    act(() => result.current.setSearch('ad'));
    act(() => result.current.setSearch('ada'));

    expect(result.current.search).toBe('ada'); // the box updates immediately
    expect(fetchMock.calls).toHaveLength(before); // the server has not been asked yet

    await waitFor(() => expect(lastUrl(fetchMock)).toContain('search=ada'));
    expect(fetchMock.calls.length).toBe(before + 1);
  });

  it('drops an emptied filter from the request', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());

    act(() => result.current.setFilter('status', 'paid'));
    await waitFor(() => expect(lastUrl(fetchMock)).toContain('status=paid'));

    act(() => result.current.setFilter('status', ''));
    await waitFor(() => expect(lastUrl(fetchMock)).not.toContain('status='));
  });

  it('sorts newest first on a new column, then flips on the same column', async () => {
    mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());

    act(() => result.current.toggleSort('due_date'));
    expect([result.current.sortBy, result.current.sortOrder]).toEqual(['due_date', 'desc']);

    act(() => result.current.toggleSort('due_date'));
    expect(result.current.sortOrder).toBe('asc');

    act(() => result.current.toggleSort('due_date'));
    expect(result.current.sortOrder).toBe('desc');

    act(() => result.current.setPage(2));
    act(() => result.current.toggleSort('total'));
    expect(result.current.page).toBe(1);
  });
});

describe('useDataTable: reload and failure', () => {
  it('reload() asks the server again', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());
    const before = fetchMock.calls.length;

    await act(async () => {
      await result.current.reload();
    });

    expect(fetchMock.calls.length).toBe(before + 1);
  });

  it('reports a server error after one retry, and stops showing a spinner', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => json({}, 500) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);

    await waitFor(() => expect(result.current.error).toBe('HTTP 500'));
    expect(fetchMock.calls).toHaveLength(2);
    expect(result.current.loading).toBe(false);
  });

  it('does not retry a client error', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => json({}, 403) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);

    await waitFor(() => expect(result.current.error).toBe('HTTP 403'));
    expect(fetchMock.calls).toHaveLength(1);
  });

  it('keeps showing earlier rows if a refresh fails, alongside the error', async () => {
    let fail = false;
    mockFetch([{ match: 'GET /api/invoices', respond: () => (fail ? json({}, 500) : pageOf(1)) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);
    await waitFor(() => expect(result.current.data).not.toBeNull());

    fail = true;
    await act(async () => {
      await result.current.reload();
    });

    await waitFor(() => expect(result.current.error).toBe('HTTP 500'));
    expect(result.current.data?.items[0].id).toBe('row-1');
  });

  it('says the person is offline instead of spinning forever, and recovers when back online', async () => {
    onlineManager.setOnline(false);
    mockFetch([{ match: 'GET /api/invoices', respond: () => pageOf(1) }]);
    const { wrapper } = setup();
    const { result } = hook(wrapper);

    await waitFor(() => expect(result.current.error).toBe('You appear to be offline'));
    expect(result.current.loading).toBe(false);

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));
    expect(result.current.error).toBeNull();
  });

  it('works with the real fetch contract: a thrown network error becomes an error message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const { wrapper } = setup();
    const { result } = hook(wrapper);

    await waitFor(() => expect(result.current.error).toBe('Failed to fetch'));
  });
});
