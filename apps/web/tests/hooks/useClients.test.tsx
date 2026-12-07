import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useClients, withClientAtTop } from '@/hooks/useClients';

import { json, mockFetch } from '../helpers/fetch';
import { QueryWrapper } from '../helpers/render';

const ADA = { id: 'c-ada', name: 'Ada Ltd', preferred_currency: 'NGN' };
const BOB = { id: 'c-bob', name: 'Bob Inc', preferred_currency: 'USD' };

/*
 * The create forms all read the same client list. These tests pin the two
 * properties that make that safe: one request behind several readers, and a
 * client created inline surviving the next read.
 */

describe('useClients: one list, shared', () => {
  it('serves every caller from a single request', async () => {
    const fetchMock = mockFetch([
      { match: 'GET /api/clients', respond: () => [ADA, BOB] },
    ]);

    const { result } = renderHook(
      () => ({ invoices: useClients(), quotes: useClients() }),
      { wrapper: QueryWrapper },
    );

    await waitFor(() => expect(result.current.invoices.isSuccess).toBe(true));

    expect(result.current.quotes.data).toEqual([ADA, BOB]);
    expect(
      fetchMock.calls.filter((call) => call.url.includes('/clients')),
    ).toHaveLength(1);
  });

  it('puts a client created inline at the top, without duplicating it', () => {
    expect(withClientAtTop([ADA, BOB], BOB).map((client) => client.id)).toEqual([
      'c-bob',
      'c-ada',
    ]);

    expect(withClientAtTop(undefined, ADA).map((client) => client.id)).toEqual([
      'c-ada',
    ]);
  });

  it("surfaces the server's reason instead of an empty list", async () => {
    mockFetch([
      {
        match: 'GET /api/clients',
        respond: () => json({ detail: 'Clients are unavailable.' }, 503),
      },
    ]);

    const { result } = renderHook(() => useClients(), { wrapper: QueryWrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe('Clients are unavailable.');
  });
});
