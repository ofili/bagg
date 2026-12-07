'use client';

import { useQuery } from '@tanstack/react-query';

import { API_BASE } from '@/lib/query';

/** The signed-in person and their workspace, as /auth/me describes them. */
export type Me = {
  user: {
    email: string;
    full_name?: string | null;
    avatar_url?: string | null;
  };
  workspace: {
    id?: string;
    business_name?: string | null;
    default_currency?: string | null;
    onboarding_completed?: boolean;
  };
};

/**
 * Not signed in, or the lookup failed: null. This is not an error screen. The
 * session guard handles an expired session separately.
 */
export async function fetchMe(signal?: AbortSignal): Promise<Me | null> {
  const response = await fetch(`${API_BASE}/auth/me`, {
    credentials: 'include',
    cache: 'no-store',
    signal,
  });

  return response.ok ? ((await response.json()) as Me) : null;
}

/**
 * One shared copy of /auth/me. The menu, the phone tab bar, the dashboard and
 * the setup checklist all ask for it, and the query cache turns those into a
 * single request. Use `queryClient.fetchQuery(meQueryOptions)` from places
 * that are not components.
 */
export const meQueryOptions = {
  queryKey: ['me'] as const,
  queryFn: ({ signal }: { signal?: AbortSignal }) => fetchMe(signal),
};

export function useMeQuery() {
  return useQuery(meQueryOptions);
}

export function useMe(): Me | null {
  return useMeQuery().data ?? null;
}
