import { useEffect } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ControlPlaneProviders } from '@/components/control-plane/ControlPlaneProviders';
import { ControlPlaneApiError } from '@/lib/control-plane-api';

function QueryClientProbe({
  onClient,
}: {
  onClient: (client: QueryClient) => void;
}) {
  const client = useQueryClient();

  useEffect(() => {
    onClient(client);
  }, [client, onClient]);

  return null;
}

describe('ControlPlaneProviders', () => {
  it('creates an isolated QueryClient from the customer application', () => {
    const customerClient = new QueryClient();
    const captureClient = vi.fn();

    render(
      <QueryClientProvider client={customerClient}>
        <ControlPlaneProviders>
          <QueryClientProbe onClient={captureClient} />
        </ControlPlaneProviders>
      </QueryClientProvider>,
    );

    expect(captureClient).toHaveBeenCalled();

    const staffClient = captureClient.mock.calls[0][0];

    expect(staffClient).toBeInstanceOf(QueryClient);
    expect(staffClient).not.toBe(customerClient);
  });

  it('uses the staff-specific query defaults', () => {
    const captureClient = vi.fn();

    render(
      <ControlPlaneProviders>
        <QueryClientProbe onClient={captureClient} />
      </ControlPlaneProviders>,
    );

    const staffClient = captureClient.mock.calls[0][0];
    const defaults = staffClient.getDefaultOptions();

    expect(defaults.queries?.staleTime).toBe(0);
    expect(defaults.queries?.gcTime).toBe(5 * 60_000);
    expect(defaults.queries?.refetchOnWindowFocus).toBe(true);
    expect(defaults.mutations?.retry).toBe(false);
  });

  it('retries server failures only once', () => {
    const captureClient = vi.fn();

    render(
      <ControlPlaneProviders>
        <QueryClientProbe onClient={captureClient} />
      </ControlPlaneProviders>,
    );

    const staffClient = captureClient.mock.calls[0][0];
    const retry = staffClient.getDefaultOptions().queries?.retry;

    expect(typeof retry).toBe('function');

    if (typeof retry !== 'function') {
      throw new Error('Expected a staff query retry function.');
    }

    expect(retry(0, new ControlPlaneApiError(503))).toBe(true);
    expect(retry(1, new ControlPlaneApiError(503))).toBe(false);
  });

  it('does not retry client, authorization or validation failures', () => {
    const captureClient = vi.fn();

    render(
      <ControlPlaneProviders>
        <QueryClientProbe onClient={captureClient} />
      </ControlPlaneProviders>,
    );

    const staffClient = captureClient.mock.calls[0][0];
    const retry = staffClient.getDefaultOptions().queries?.retry;

    expect(typeof retry).toBe('function');

    if (typeof retry !== 'function') {
      throw new Error('Expected a staff query retry function.');
    }

    for (const status of [400, 401, 403, 404, 422, 429]) {
      expect(retry(0, new ControlPlaneApiError(status))).toBe(false);
    }
  });

  it('retries network failures once', () => {
    const captureClient = vi.fn();

    render(
      <ControlPlaneProviders>
        <QueryClientProbe onClient={captureClient} />
      </ControlPlaneProviders>,
    );

    const staffClient = captureClient.mock.calls[0][0];
    const retry = staffClient.getDefaultOptions().queries?.retry;

    expect(typeof retry).toBe('function');

    if (typeof retry !== 'function') {
      throw new Error('Expected a staff query retry function.');
    }

    const networkError = new TypeError('Failed to fetch');

    expect(retry(0, networkError)).toBe(true);
    expect(retry(1, networkError)).toBe(false);
  });
});