/*
 * Shared fetch helper and cache keys for TanStack Query.
 *
 * - Always calls the global `fetch` at call time. SessionGuard wraps
 *   window.fetch while the signed-in app is open, and that wrapper is what
 *   turns an expired session (401) into a redirect to /login. Do not capture
 *   a reference to fetch at module load.
 * - Throws ApiHttpError so callers and the retry policy can tell a client
 *   error (4xx: do not retry) from a server or network failure (retry once).
 */

export const API_BASE = '/api';

/** Every list query lives under this key so one call can refresh them all. */
export const TABLE_QUERY_KEY = 'table' as const;

export class ApiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

/** Build an error from a failed response, preferring the server's own reason. */
export async function readError(response: Response, fallback: string): Promise<ApiHttpError> {
  const result = await response.json().catch(() => ({}));

  return new ApiHttpError(response.status, result.detail || result.message || fallback);
}

export async function fetchJson<T>(
  path: string,
  init: { signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    signal: init.signal,
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new ApiHttpError(response.status);
  }

  return (await response.json()) as T;
}

/** Retry server and network failures once. Never retry a 4xx. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiHttpError && error.status < 500) {
    return false;
  }

  return failureCount < 1;
}
