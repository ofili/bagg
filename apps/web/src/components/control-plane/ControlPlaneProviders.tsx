
'use client';

import { useState, type ReactNode } from 'react';
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

import { ControlPlaneApiError } from '@/lib/control-plane-api';

function shouldRetryControlPlaneRequest(
  failureCount: number,
  error: unknown,
): boolean {
  if (error instanceof ControlPlaneApiError) {
    return error.status >= 500 && failureCount < 1;
  }

  // Network failures may be retried once.
  return failureCount < 1;
}

export function ControlPlaneProviders({
  children,
}: {
  children: ReactNode;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 0,
            gcTime: 5 * 60_000,
            retry: shouldRetryControlPlaneRequest,
            refetchOnWindowFocus: true,
          },
          mutations: {
            retry: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      {children}
    </QueryClientProvider>
  );
}