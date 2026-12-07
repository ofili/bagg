'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { loadQuoteBundle, type QuoteBundle } from '@/lib/quote-api';
import type { QuoteDetail } from '@/lib/quote-detail';

export const quoteQueryKey = (quoteId: string | undefined) => ['quote', quoteId] as const;

/**
 * Loads one quote and its revisions through the shared cache. Revisiting a
 * quote shows the last copy at once and re-checks it, and a reload after a
 * save no longer swaps the whole page for a spinner.
 */
export function useQuoteDetail(quoteId: string | undefined) {
  const query = useQuery({
    queryKey: quoteQueryKey(quoteId),
    queryFn: ({ signal }) => loadQuoteBundle(quoteId as string, signal),
    enabled: Boolean(quoteId),
  });

  const queryClient = useQueryClient();
  const { refetch } = query;

  /** Show the server's reply to a save at once, without waiting for a reload. */
  const setQuote = useCallback(
    (quote: QuoteDetail) => {
      queryClient.setQueryData<QuoteBundle>(quoteQueryKey(quoteId), (bundle) =>
        bundle ? { ...bundle, quote } : bundle,
      );
    },
    [queryClient, quoteId],
  );

  const reload = useCallback(async () => {
    await refetch();
  }, [refetch]);

  let error: string | null = null;

  if (query.error) {
    error = query.error instanceof Error ? query.error.message : 'Quote could not be loaded.';
  }

  return {
    quote: query.data?.quote ?? null,
    revisions: query.data?.revisions ?? [],
    loading: Boolean(quoteId) && query.isPending && !error,
    error,
    reload,
    setQuote,
  };
}
