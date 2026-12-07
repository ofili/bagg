import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';

import { ToastProvider } from '@/components/ui/Toast';

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
}

/** A wrapper for renderHook: one query client per mount, no retries. */
export function QueryWrapper({ children }: { children: ReactNode }) {
  const [client] = useState(() => createTestQueryClient());

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function Providers({ children, client }: { children: ReactNode; client?: QueryClient }) {
  return (
    <QueryClientProvider client={client ?? createTestQueryClient()}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

export function renderWithProviders(ui: ReactElement, client?: QueryClient) {
  return render(ui, { wrapper: ({ children }) => <Providers client={client}>{children}</Providers> });
}
