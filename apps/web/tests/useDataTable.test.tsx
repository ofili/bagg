import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useDataTable } from '@/hooks/useDataTable';
import { shouldRetry } from '@/lib/query';

const page = (n: number) => ({ items: [{ id: `row-${n}` }], total: 40, page: n, per_page: 20, total_pages: 2 });

function wrapper(client?: QueryClient) {
  const c = client ?? new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: shouldRetry, retryDelay: 1 } } });
  return { c, W: ({ children }: { children: ReactNode }) => <QueryClientProvider client={c}>{children}</QueryClientProvider> };
}

function mockFetch(handler: (url: string) => Response | Promise<Response>) {
  const fn = vi.fn((input: RequestInfo | URL) => Promise.resolve(handler(String(input))));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => vi.unstubAllGlobals());

describe('useDataTable on TanStack Query', () => {
  it('loads, then exposes data with loading=false', async () => {
    const f = mockFetch(() => json(page(1)));
    const { W } = wrapper();
    const { result } = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(f.mock.calls[0][0]).toContain('/api/invoices?');
    expect(String(f.mock.calls[0][0])).toContain('page=1');
  });

  it('keeps previous rows visible while the next page loads (no blank table)', async () => {
    let release: (r: Response) => void = () => {};
    mockFetch((url) => (/[?&]page=2(&|$)/.test(url) ? (new Promise<Response>((r) => (release = r)) as unknown as Response) : json(page(1))));
    const { W } = wrapper();
    const { result } = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-1'));
    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.refreshing).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.data?.items[0].id).toBe('row-1'); // still the old rows
    await act(async () => release(json(page(2))));
    await waitFor(() => expect(result.current.data?.items[0].id).toBe('row-2'));
    expect(result.current.refreshing).toBe(false);
  });

  it('paints cached rows instantly on remount, then revalidates (staleTime 0)', async () => {
    const f = mockFetch(() => json(page(1)));
    const { c, W } = wrapper();
    const first = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();
    const callsBefore = f.mock.calls.length;
    const second = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: wrapper(c).W });
    expect(second.result.current.data?.items[0].id).toBe('row-1'); // instant, no skeleton
    expect(second.result.current.loading).toBe(false);
    await waitFor(() => expect(f.mock.calls.length).toBeGreaterThan(callsBefore)); // and it re-checked
  });

  it('surfaces a 500 as error after one retry', async () => {
    const f = mockFetch(() => json({}, 500));
    const { W } = wrapper();
    const { result } = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    await waitFor(() => expect(result.current.error).toBe('HTTP 500'));
    expect(f.mock.calls.length).toBe(2); // first try + exactly one retry
    expect(result.current.loading).toBe(false);
  });

  it('does not retry a 4xx', async () => {
    const f = mockFetch(() => json({}, 403));
    const { W } = wrapper();
    const { result } = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    await waitFor(() => expect(result.current.error).toBe('HTTP 403'));
    expect(f.mock.calls.length).toBe(1);
  });

  it('reload() refetches; filters and search go to the server and reset to page 1', async () => {
    const f = mockFetch(() => json(page(1)));
    const { W } = wrapper();
    const { result } = renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices' }), { wrapper: W });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    const n = f.mock.calls.length;
    await act(async () => { await result.current.reload(); });
    expect(f.mock.calls.length).toBe(n + 1);
    act(() => result.current.setFilter('status', 'paid'));
    await waitFor(() => expect(String(f.mock.calls.at(-1)![0])).toContain('status=paid'));
    expect(result.current.page).toBe(1);
  });

  it('inline extraParams objects do not cause a refetch loop', async () => {
    const f = mockFetch(() => json(page(1)));
    const { W } = wrapper();
    renderHook(() => useDataTable<{ id: string }>({ endpoint: '/invoices', extraParams: { status: 'overdue' } }), { wrapper: W });
    await waitFor(() => expect(f.mock.calls.length).toBe(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(f.mock.calls.length).toBe(1);
  });
});
