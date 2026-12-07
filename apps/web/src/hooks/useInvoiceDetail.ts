'use client';

import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';

import { loadInvoiceBundle, type InvoiceBundle } from '@/lib/invoice-api';

export const invoiceQueryKey = (invoiceId: string | undefined) => ['invoice', invoiceId] as const;

/**
 * Loads one invoice and everything shown with it, through the shared cache.
 *
 * - Coming back to an invoice paints the last copy at once and re-checks it.
 *   Each invoice has its own cache entry, so one invoice can never appear
 *   under another's address.
 * - A slower, older request can no longer overwrite a newer one: the query
 *   layer cancels and discards it.
 * - A failed reload keeps the last good copy but still reports the error, and
 *   the page then shows the error rather than a balance that may be out of date.
 */
export function useInvoiceDetail(invoiceId: string | undefined) {
  const query = useQuery({
    queryKey: invoiceQueryKey(invoiceId),
    queryFn: ({ signal }) => loadInvoiceBundle(invoiceId as string, signal),
    enabled: Boolean(invoiceId),
  });

  const { refetch } = query;

  const reload = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const bundle: InvoiceBundle | undefined = query.data;

  let error: string | null = null;

  if (!invoiceId) {
    error = 'No invoice was specified.';
  } else if (query.error) {
    error = query.error instanceof Error ? query.error.message : 'Invoice could not be loaded.';
  }

  return {
    invoice: bundle?.invoice ?? null,
    events: bundle?.events ?? [],
    claims: bundle?.claims ?? [],
    receipts: bundle?.receipts ?? [],
    revisions: bundle?.revisions ?? [],
    reminders: bundle?.reminders ?? [],
    eventsError: bundle?.eventsError ?? null,
    claimsError: bundle?.claimsError ?? null,
    receiptsError: bundle?.receiptsError ?? null,
    loading: Boolean(invoiceId) && query.isPending && !error,
    error,
    reload,
  };
}
