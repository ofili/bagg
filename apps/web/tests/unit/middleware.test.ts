// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { config, proxy } from '@/proxy';
import { CREATE_ITEMS, MONEY_TABS, NAV_ITEMS } from '@/components/mobile/navItems';

const ORIGIN = 'https://app.bagg.test';

function request(
  pathAndQuery: string,
  signedIn = false,
  staffSignedIn = false,
) {
  const cookies = [
    signedIn ? 'bagg_session=abc123' : null,
    staffSignedIn ? 'bagg_admin_session=staff123' : null,
  ].filter(Boolean);

  return new NextRequest(`${ORIGIN}${pathAndQuery}`, {
    headers: cookies.length
      ? { cookie: cookies.join('; ') }
      : {},
  });
}

function redirectTarget(response: Response) {
  const location = response.headers.get('location');
  return location ? new URL(location) : null;
}

const passesThrough = (response: Response) => response.headers.get('x-middleware-next') === '1';

describe('signed-out visitors', () => {
  it('are sent to /login and returned to where they were going', () => {
    const response = proxy(request('/invoices/abc?tab=payments'));
    const target = redirectTarget(response)!;

    expect(response.status).toBe(307);
    expect(target.pathname).toBe('/login');
    // Encoded exactly once, so the login page can read it back.
    expect(target.searchParams.get('next')).toBe('/invoices/abc?tab=payments');
  });

  it('cannot open any page that is linked from the app', () => {
    const linked = [
      ...NAV_ITEMS.map((item) => item.href),
      ...MONEY_TABS.map((tab) => tab.href),
      ...CREATE_ITEMS.map((item) => item.href),
      '/settings',
      '/profile',
    ];

    for (const href of linked) {
      const target = redirectTarget(proxy(request(href)));
      expect(target?.pathname, href).toBe('/login');
    }
  });

  it('cannot open ANY top-level section of the signed-in app', () => {
    // Guards against shipping a new section under src/app/(app) and forgetting
    // to add it to the middleware.
    const appDir = path.resolve(__dirname, '../../src/app/(app)');
    const sections = fs
      .readdirSync(appDir, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          // This one is retired: it 308s to the staff surface, which has its
          // own cookie gate (checked below).
          entry.name !== 'control-plane',
      )
      .map((entry) => `/${entry.name}`);

    expect(sections.length).toBeGreaterThan(5);

    for (const section of sections) {
      const target = redirectTarget(proxy(request(section)));
      expect(target?.pathname, `${section} is reachable without signing in`).toBe('/login');
    }

    // The old customer control-plane route hands over to the staff surface,
    // where a missing staff cookie redirects again to /control/login.
    expect(redirectTarget(proxy(request('/control-plane')))?.pathname).toBe(
      '/control/analytics',
    );
    expect(redirectTarget(proxy(request('/control/analytics')))?.pathname).toBe(
      '/control/login',
    );
  });

  it('are sent to /login from onboarding too, with nowhere to return to', () => {
    const target = redirectTarget(proxy(request('/onboarding')))!;
    expect(target.pathname).toBe('/login');
    expect(target.searchParams.has('next')).toBe(false);
  });

  it.each(['/', '/login', '/signup', '/pricing', '/i/abc123', '/q/abc123', '/r/abc123'])(
    'can still reach %s',
    (route) => {
      expect(passesThrough(proxy(request(route)))).toBe(true);
    },
  );
});

describe('signed-in visitors', () => {
  it('skip the login and signup pages', () => {
    expect(redirectTarget(proxy(request('/login', true)))?.pathname).toBe('/dashboard');
    expect(redirectTarget(proxy(request('/signup', true)))?.pathname).toBe('/dashboard');
  });

  it('can still reach /login when their session was just found to be expired', () => {
    // Otherwise a stale cookie would bounce them away from signing in again.
    expect(passesThrough(proxy(request('/login?expired=1&next=%2Finvoices', true)))).toBe(true);
  });

  it('can open the app', () => {
    for (const route of ['/dashboard', '/invoices', '/engagements', '/onboarding']) {
      expect(passesThrough(proxy(request(route, true))), route).toBe(true);
    }
  });
});

describe('staff session boundary', () => {
  it('allows login with a stale staff cookie', () => {
    expect(
      passesThrough(
        proxy(request('/control/login?reason=expired', false, true)),
      ),
    ).toBe(true);
  });

  it('does not accept a customer session as staff authentication', () => {
    const response = proxy(
      request('/control/analytics', true, false),
    );

    const target = redirectTarget(response)!;

    expect(target.pathname).toBe('/control/login');
    expect(target.searchParams.get('next')).toBe('/control/analytics');
  });

  it('allows a staff cookie through to the server-side session check', () => {
    expect(
      passesThrough(
        proxy(request('/control/analytics', false, true)),
      ),
    ).toBe(true);
  });

  it('does not redirect staff away from login based on cookie presence', () => {
    expect(
      passesThrough(
        proxy(request('/control/login', false, true)),
      ),
    ).toBe(true);
  });

  it('does not require a customer cookie to access staff login', () => {
    expect(
      passesThrough(proxy(request('/control/login'))),
    ).toBe(true);
  });

  it('allows the staff password recovery pages without a session', () => {
    for (const route of [
      '/control/forgot-password',
      '/control/reset-password?token=abc123',
    ]) {
      expect(passesThrough(proxy(request(route))), route).toBe(true);
    }
  });
});

describe('every response', () => {
  it.each([
    ['a redirect', request('/invoices')],
    ['a normal page', request('/pricing')],
    ['an app page', request('/dashboard', true)],
  ])('carries the security headers (%s)', (_label, req) => {
    const {headers} = proxy(req);

    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('permissions-policy')).toContain('camera=()');
  });
});

describe('matcher', () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it.each(['/api/invoices', '/_next/static/chunks/app.js', '/_next/image', '/icon.png', '/logo.svg', '/favicon.ico'])(
    'skips %s',
    (route) => {
      expect(matcher.test(route)).toBe(false);
    },
  );

  it.each(['/', '/dashboard', '/invoices/abc', '/sw.js', '/offline.html', '/manifest.json'])(
    'runs for %s',
    (route) => {
      expect(matcher.test(route)).toBe(true);
    },
  );

  it('serves the service worker and offline page without a session (they are not protected)', () => {
    for (const route of ['/sw.js', '/offline.html', '/manifest.json']) {
      expect(passesThrough(proxy(request(route))), route).toBe(true);
    }
  });
});
