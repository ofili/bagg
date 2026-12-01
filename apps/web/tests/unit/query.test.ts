import { describe, expect, it, vi } from 'vitest';

import { ApiHttpError, fetchJson, shouldRetry } from '@/lib/query';

import { json, mockFetch } from '../helpers/fetch';

describe('shouldRetry', () => {
  it('retries a server or network failure exactly once', () => {
    expect(shouldRetry(0, new ApiHttpError(500))).toBe(true);
    expect(shouldRetry(1, new ApiHttpError(500))).toBe(false);
    expect(shouldRetry(0, new TypeError('Failed to fetch'))).toBe(true);
  });

  it.each([400, 401, 403, 404, 422, 429])('never retries a %i: asking again will not change the answer', (status) => {
    expect(shouldRetry(0, new ApiHttpError(status))).toBe(false);
  });
});

describe('fetchJson', () => {
  it('prefixes /api, sends the session cookie and parses JSON', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/invoices', respond: () => ({ items: [] }) }]);

    await expect(fetchJson('/invoices?page=1')).resolves.toEqual({ items: [] });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/invoices?page=1');
    expect(init).toMatchObject({ credentials: 'include' });
  });

  it('throws an ApiHttpError carrying the status', async () => {
    mockFetch([{ match: 'GET /api/x', respond: () => json({}, 403) }]);

    await expect(fetchJson('/x')).rejects.toMatchObject({ name: 'ApiHttpError', status: 403, message: 'HTTP 403' });
  });

  it('passes the abort signal through so superseded requests can be cancelled', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/x', respond: () => ({}) }]);
    const controller = new AbortController();

    await fetchJson('/x', { signal: controller.signal });

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });

  it('looks up the global fetch at call time, so SessionGuard can wrap it later', async () => {
    mockFetch([{ match: 'GET /api/x', respond: () => ({ ok: true }) }]);
    const guarded = vi.fn(async () => json({ guarded: true }));
    vi.stubGlobal('fetch', guarded);

    await expect(fetchJson('/x')).resolves.toEqual({ guarded: true });
    expect(guarded).toHaveBeenCalledTimes(1);
  });
});
