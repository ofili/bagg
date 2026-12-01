'use client';

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { shouldRetry } from '@/lib/query';

/*
 * One QueryClient per signed-in session.
 *
 * It is created inside (app)/layout.tsx, so it is dropped when the person
 * leaves the signed-in app (logout, expired session). Cached invoices and
 * clients therefore never carry over to the next person on the same device.
 *
 * Money screens must never show stale numbers as if they were current, so
 * the default staleTime is 0: cached data paints instantly, then is
 * re-checked in the background every time a screen mounts or the tab regains
 * focus.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 0,
            gcTime: 5 * 60_000,
            retry: shouldRetry,
            refetchOnWindowFocus: true,
          },
          mutations: { retry: false },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
