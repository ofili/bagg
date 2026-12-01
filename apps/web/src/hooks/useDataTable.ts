'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { ApiHttpError, TABLE_QUERY_KEY, fetchJson } from '@/lib/query';

export type PaginatedData<T> = {
  items: T[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
};

type UseDataTableConfig = {
  endpoint: string;
  defaultSortBy?: string;
  defaultSortOrder?: 'asc' | 'desc';
  defaultPerPage?: number;
  extraParams?: Record<string, string>;
};

/*
 * Shared list state for invoices, quotes, receipts and the dashboard
 * attention panel.
 *
 * The return shape is unchanged, so no page needed to change. What is new:
 *
 * - Results are cached. Going back to a list paints the last result at once
 *   and re-checks it in the background (staleTime is 0 on purpose, see
 *   QueryProvider).
 * - Changing page, sort, filter or search keeps the previous rows on screen
 *   until the next ones arrive, instead of blanking the table.
 *   `loading` is now true only while there is nothing to show yet; use
 *   `refreshing` to show a subtle "updating" state.
 * - Requests that are no longer needed are cancelled by the query layer.
 */
export function useDataTable<T>(config: UseDataTableConfig) {
  const {
    endpoint,
    defaultSortBy = 'created_at',
    defaultSortOrder = 'desc',
    defaultPerPage = 20,
    extraParams = {},
  } = config;

  const [page, setPageRaw] = useState(1);
  const [perPage, setPerPageRaw] = useState(defaultPerPage);
  const [search, setSearchRaw] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState(defaultSortBy);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(
    defaultSortOrder,
  );
  const [filters, setFiltersRaw] = useState<Record<string, string>>({});

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setSearch = useCallback((value: string) => {
    setSearchRaw(value);
    setPageRaw(1);

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(value);
      debounceRef.current = null;
    }, 300);
  }, []);

  const setPage = useCallback((value: number) => {
    setPageRaw(value);
  }, []);

  const setPerPage = useCallback((value: number) => {
    setPerPageRaw(value);
    setPageRaw(1);
  }, []);

  const setFilter = useCallback((key: string, value: string) => {
    setFiltersRaw((previous) => ({
      ...previous,
      [key]: value,
    }));
    setPageRaw(1);
  }, []);

  const toggleSort = useCallback(
    (key: string) => {
      if (sortBy !== key) {
        setSortBy(key);
        setSortOrder('desc');
      } else {
        setSortOrder((order) => (order === 'desc' ? 'asc' : 'desc'));
      }

      setPageRaw(1);
    },
    [sortBy],
  );

  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  // A stable key for the caller's inline `extraParams` object.
  const extraParamsKey = JSON.stringify(extraParams);

  const queryString = useMemo(() => {
    const extra = JSON.parse(extraParamsKey) as Record<string, string>;

    const params = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
      sort_by: sortBy,
      sort_order: sortOrder,
      ...extra,
    });

    if (debouncedSearch) {
      params.set('search', debouncedSearch);
    }

    Object.entries(filters).forEach(([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    });

    // Sorted, so the same filters always produce the same cache key.
    params.sort();
    return params.toString();
  }, [
    page,
    perPage,
    sortBy,
    sortOrder,
    debouncedSearch,
    filters,
    extraParamsKey,
  ]);

  const query = useQuery({
    queryKey: [TABLE_QUERY_KEY, endpoint, queryString],
    queryFn: ({ signal }) =>
      fetchJson<PaginatedData<T>>(`${endpoint}?${queryString}`, { signal }),
    placeholderData: keepPreviousData,
  });

  const reload = useCallback(async () => {
    await query.refetch();
  }, [query]);

  let error: string | null = null;

  if (query.error) {
    error =
      query.error instanceof ApiHttpError
        ? query.error.message
        : query.error instanceof Error
          ? query.error.message
          : 'Failed to load data';
  } else if (query.fetchStatus === 'paused' && !query.data) {
    // The browser is offline and there is nothing cached to show.
    error = 'You appear to be offline';
  }

  return {
    page,
    perPage,
    search,
    sortBy,
    sortOrder,
    filters,

    setPage,
    setPerPage,
    setSearch,
    setFilter,
    toggleSort,

    data: query.data ?? null,
    /** True only while there is no data to show yet. */
    loading: query.isPending && !error,
    /** True while fresh data is loading behind rows that are already shown. */
    refreshing: query.isFetching && !query.isPending,
    error,
    reload,
  };
}
