'use client';

/*
 * The workspace's clients, read through the query cache.
 *
 * The create forms used to fetch /clients themselves, once, and preselect
 * the first row. That left three copies of the same request, a client added
 * in another tab never appearing, and a client created inline vanishing on
 * the next fetch. One cache entry fixes all three, and gives the forms a
 * real error state instead of an empty list.
 */

import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';

import { API_BASE, readError } from '@/lib/query';

export const CLIENTS_QUERY_KEY = ['clients'] as const;

export interface ClientSummary {
  id: string;
  name: string;
  email?: string | null;
  preferred_currency: string;
  default_payment_terms_days?: number;
}

async function fetchClients(): Promise<ClientSummary[]> {
  const response = await fetch(`${API_BASE}/clients`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw await readError(response, 'Could not load clients.');
  }

  const data = await response.json().catch(() => []);

  return Array.isArray(data) ? (data as ClientSummary[]) : [];
}

/**
 * Read the client list.
 *
 * Callers pass the shape they already use (`Client`, `QuoteClient`,
 * `ClientItem`). The server returns the full object, so a narrower type is
 * safe and the cached rows stay the same objects for every caller.
 */
export function useClients<
  T extends ClientSummary = ClientSummary,
>(): UseQueryResult<T[]> {
  return useQuery({
    queryKey: CLIENTS_QUERY_KEY,
    queryFn: async () => (await fetchClients()) as T[],
  });
}

/**
 * Put a just-created client at the top of a cached list, replacing any stale
 * copy of the same row.
 */
export function withClientAtTop<T extends { id: string }>(
  list: T[] | undefined,
  client: T,
): T[] {
  return [client, ...(list ?? []).filter((cached) => cached.id !== client.id)];
}

/**
 * Put a client created inline at the top of the cached list.
 *
 * Without this the new client disappears on the next refetch while the form
 * still has it selected, which is exactly the state that used to submit an
 * invoice for a client the picker no longer showed.
 */
export function useRememberClient() {
  const queryClient = useQueryClient();

  return (client: ClientSummary) => {
    queryClient.setQueryData<ClientSummary[]>(CLIENTS_QUERY_KEY, (list) =>
      withClientAtTop(list, client),
    );
  };
}
