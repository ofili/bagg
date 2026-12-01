import { vi } from 'vitest';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | object;

export interface FetchRoute {
  /** Matches `METHOD path`, for example `GET /api/clients`. Strings match the start; RegExps match anywhere. */
  match: string | RegExp;
  respond: Handler;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/**
 * Replaces global fetch. A request with no matching route fails the test
 * loudly instead of quietly returning nothing.
 */
export function mockFetch(routes: FetchRoute[]) {
  const calls: { method: string; url: string; init?: RequestInit }[] = [];

  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const key = `${method} ${url}`;
    calls.push({ method, url, init });

    const route = routes.find((r) =>
      typeof r.match === 'string' ? key.startsWith(r.match) : r.match.test(key),
    );

    if (!route) throw new Error(`Unmocked request: ${key}`);

    const result = await route.respond(url, init);
    return result instanceof Response ? result : json(result);
  });

  vi.stubGlobal('fetch', fn);

  return Object.assign(fn, { calls });
}
