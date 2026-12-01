// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { config, middleware } from '@/middleware';
import { CREATE_ITEMS, MONEY_TABS, NAV_ITEMS } from '@/components/mobile/navItems';

const ORIGIN = 'https://app.bagg.test';

function request(pathAndQuery: string, signedIn = false) {
  return new NextRequest(`${ORIGIN}${pathAndQuery}`, {
    headers: signedIn ? { cookie: 'bagg_session=abc123' } : {},
  });
}

function redirectTarget(response: Response) {
  const location = response.headers.get('location');
  return location ? new URL(location) : null;
}

const passesThrough = (response: Response) => response.headers.get('x-middleware-next') === '1';

describe('signed-out visitors', () => {
  it('are sent to /login and returned to where they were going', () => {
    const response = middleware(request('/invoices/abc?tab=payments'));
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
      const target = redirectTarget(middleware(request(href)));
      expect(target?.pathname, href).toBe('/login');
    }
  });

  it('cannot open ANY top-level section of the signed-in app', () => {
    // Guards against shipping a new section under src/app/(app) and forgetting
    // to add it to the middleware.
    const appDir = path.resolve(__dirname, '../../src/app/(app)');
    const sections = fs
      .readdirSync(appDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `/${entry.name}`);

    expect(sections.length).toBeGreaterThan(5);

    for (const section of sections) {
      const target = redirectTarget(middleware(request(section)));
      expect(target?.pathname, `${section} is reachable without signing in`).toBe('/login');
    }
  });

  it('are sent to /login from onboarding too, with nowhere to return to', () => {
    const target = redirectTarget(middleware(request('/onboarding')))!;
    expect(target.pathname).toBe('/login');
    expect(target.searchParams.has('next')).toBe(false);
  });

  it.each(['/', '/login', '/signup', '/pricing', '/i/abc123', '/q/abc123', '/r/abc123'])(
    'can still reach %s',
    (route) => {
      expect(passesThrough(middleware(request(route)))).toBe(true);
    },
  );
});

describe('signed-in visitors', () => {
  it('skip the login and signup pages', () => {
    expect(redirectTarget(middleware(request('/login', true)))?.pathname).toBe('/dashboard');
    expect(redirectTarget(middleware(request('/signup', true)))?.pathname).toBe('/dashboard');
  });

  it('can still reach /login when their session was just found to be expired', () => {
    // Otherwise a stale cookie would bounce them away from signing in again.
    expect(passesThrough(middleware(request('/login?expired=1&next=%2Finvoices', true)))).toBe(true);
  });

  it('can open the app', () => {
    for (const route of ['/dashboard', '/invoices', '/engagements', '/onboarding']) {
      expect(passesThrough(middleware(request(route, true))), route).toBe(true);
    }
  });
});

describe('every response', () => {
  it.each([
    ['a redirect', request('/invoices')],
    ['a normal page', request('/pricing')],
    ['an app page', request('/dashboard', true)],
  ])('carries the security headers (%s)', (_label, req) => {
    const headers = middleware(req).headers;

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
      expect(passesThrough(middleware(request(route))), route).toBe(true);
    }
  });
});
