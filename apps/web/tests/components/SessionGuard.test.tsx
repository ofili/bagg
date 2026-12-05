import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionGuard, expiredLoginUrl } from '@/components/navigation/SessionGuard';

import { json } from '../helpers/fetch';

/*
 * An expired session shows up as a 401 from the API. SessionGuard wraps
 * window.fetch while the signed-in app is open and, on the first such 401,
 * logs out and sends the person to /login?expired=1. jsdom cannot navigate,
 * so a navigation attempt is detected through its "not implemented" error.
 */

let original: ReturnType<typeof vi.fn>;
let consoleError: ReturnType<typeof vi.spyOn>;

const navigations = () =>
  consoleError.mock.calls.filter((call) => {
    const first = call[0] as { message?: string } | string | undefined;
    return String(typeof first === 'object' ? first?.message : first).includes('Not implemented: navigation');
  }).length;

function mount() {
  return render(<SessionGuard />);
}

beforeEach(() => {
  original = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return url.includes('/401') ? json({}, 401) : json({ ok: true });
  });
  vi.stubGlobal('fetch', original);
  window.fetch = original as unknown as typeof fetch;
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState({}, '', '/invoices?status=paid');
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

describe('SessionGuard', () => {
  it('logs out and heads to /login on the first 401 from the API, and still returns the response', async () => {
    mount();

    const response = await window.fetch('/api/401/invoices');

    expect(response.status).toBe(401);

    await vi.waitFor(() => expect(navigations()).toBe(1));

    const logout = original.mock.calls.find((call) => call[0] === '/api/auth/logout');
    expect(logout?.[1]).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('only redirects once, however many requests fail at the same moment', async () => {
    mount();

    await Promise.all([window.fetch('/api/401/a'), window.fetch('/api/401/b'), window.fetch('/api/401/c')]);
    await vi.waitFor(() => expect(navigations()).toBe(1));

    const logouts = original.mock.calls.filter((call) => call[0] === '/api/auth/logout');
    expect(logouts).toHaveLength(1);
  });

  it('ignores 401s from /api/auth, so a wrong login code does not look like an expired session', async () => {
    mount();

    await window.fetch('/api/auth/401/verify');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(navigations()).toBe(0);
    expect(original.mock.calls.some((call) => call[0] === '/api/auth/logout')).toBe(false);
  });

  it.each(['/api/control-plane/me', '/api/control/v1/me'])(
    'ignores a 401 from the staff surface (%s), which uses a separate cookie',
    async (url) => {
      original.mockResolvedValueOnce(json({}, 401));
      mount();

      await window.fetch(url);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(navigations()).toBe(0);
      expect(original.mock.calls.some((call) => call[0] === '/api/auth/logout')).toBe(false);
    },
  );

  it('ignores 401s that do not come from the API', async () => {
    mount();

    await window.fetch('/some-page/401');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(navigations()).toBe(0);
  });

  it('ignores a 401 from another site, even if its path starts with /api/', async () => {
    mount();

    await window.fetch('https://payments.example.com/api/401/charge');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(navigations()).toBe(0);
  });

  it.each([403, 404, 422, 500])('does not treat a %i as an expired session', async (status) => {
    original.mockResolvedValueOnce(json({}, status));
    mount();

    await window.fetch('/api/invoices');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(navigations()).toBe(0);
  });

  it('recognises the API when called with a URL or a Request object', async () => {
    mount();

    await window.fetch(new URL('/api/401/x', window.location.origin));
    await vi.waitFor(() => expect(navigations()).toBe(1));
  });

  it('puts fetch back exactly as it found it when the app closes', () => {
    const { unmount } = mount();

    expect(window.fetch).not.toBe(original);
    unmount();
    expect(window.fetch).toBe(original);
  });
});

describe('expiredLoginUrl', () => {
  it('returns the person to the page they were on, encoded once', () => {
    expect(expiredLoginUrl('/invoices?status=paid&page=2')).toBe(
      '/login?expired=1&next=%2Finvoices%3Fstatus%3Dpaid%26page%3D2',
    );
  });

  it('survives a round trip through the safe-path check used by the login page', async () => {
    const { getSafeNextPath } = await import('@/lib/onboarding-navigation');
    const url = new URL(expiredLoginUrl('/quotes/q-1?tab=history'), 'https://app.bagg.test');

    expect(getSafeNextPath(url.searchParams.get('next'))).toBe('/quotes/q-1?tab=history');
  });
});
