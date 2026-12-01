import { describe, expect, it } from 'vitest';

import {
  buildContinuationQuery,
  getPostAuthDestination,
  getPostSetupDestination,
  getSafeNextPath,
  readOnboardingContinuation,
} from '@/lib/onboarding-navigation';

/*
 * `next` comes from the address bar, so anyone can put anything in it.
 * getSafeNextPath is what stops /login?next=... becoming an open redirect.
 */
describe('getSafeNextPath: accepts only paths inside the app', () => {
  it.each([
    ['/dashboard', '/dashboard'],
    ['/invoices/abc-123', '/invoices/abc-123'],
    ['/invoices?status=paid&page=2', '/invoices?status=paid&page=2'],
    ['/settings#plan', '/settings#plan'],
  ])('keeps %s', (input, expected) => {
    expect(getSafeNextPath(input)).toBe(expected);
  });

  it('returns null when there is nothing to continue to', () => {
    expect(getSafeNextPath(null)).toBeNull();
    expect(getSafeNextPath('')).toBeNull();
  });

  it.each([
    ['an absolute URL', 'https://evil.example/phish'],
    ['a protocol-relative URL', '//evil.example'],
    ['a protocol-relative URL with a path', '//evil.example/dashboard'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a data: URL', 'data:text/html;base64,PHNjcmlwdD4='],
    ['a relative path without a slash', 'dashboard'],
    ['a backslash trick', '/\\evil.example'],
    ['a backslash later in the path', '/foo\\bar'],
    ['a tab inside the path', '/\t/evil.example'],
    ['a newline', '/dashboard\n'],
    ['a null byte', '/dashboard\u0000'],
    ['an encoded protocol-relative URL', '%2F%2Fevil.example'],
    ['malformed percent-encoding', '%2F%E0%A4%A'],
  ])('rejects %s', (_label, input) => {
    expect(getSafeNextPath(input)).toBeNull();
  });

  it('still understands the legacy double-encoded form', () => {
    expect(getSafeNextPath('%2Finvoices%3Fstatus%3Dpaid')).toBe('/invoices?status=paid');
    expect(getSafeNextPath('%2fdashboard')).toBe('/dashboard');
  });

  it.each(['/login', '/login?next=/dashboard', '/signup', '/onboarding', '/onboarding/plan'])(
    'refuses %s, which would bounce the person in a loop',
    (input) => {
      expect(getSafeNextPath(input)).toBeNull();
    },
  );
});

describe('readOnboardingContinuation', () => {
  const params = (entries: Record<string, string>) => new URLSearchParams(entries);

  it('reads a valid plan, interval and next path', () => {
    expect(
      readOnboardingContinuation(
        params({ next: '/invoices', plan: 'professional', billing_interval: 'annual' }),
      ),
    ).toEqual({ next: '/invoices', plan: 'professional', billingInterval: 'annual' });
  });

  it('drops anything it does not recognise instead of trusting it', () => {
    expect(
      readOnboardingContinuation(
        params({ next: '//evil.example', plan: 'enterprise_free', billing_interval: 'weekly' }),
      ),
    ).toEqual({ next: null, plan: null, billingInterval: null });
  });

  it('works with nothing in the query string', () => {
    expect(readOnboardingContinuation(params({}))).toEqual({
      next: null,
      plan: null,
      billingInterval: null,
    });
  });
});

describe('buildContinuationQuery', () => {
  it('includes only what is present, and encodes it', () => {
    expect(buildContinuationQuery({ next: null, plan: null, billingInterval: null })).toBe('');
    expect(
      buildContinuationQuery({ next: '/invoices?status=paid', plan: 'creator_pro', billingInterval: 'monthly' }),
    ).toBe('next=%2Finvoices%3Fstatus%3Dpaid&plan=creator_pro&billing_interval=monthly');
  });
});

describe('where to go after signing in or finishing setup', () => {
  const none = { next: null, plan: null, billingInterval: null } as const;
  const withNext = { next: '/quotes', plan: null, billingInterval: null } as const;
  const withPlan = { next: null, plan: 'professional', billingInterval: 'annual' } as const;

  it('sends someone who has not finished setup to onboarding, keeping their intent', () => {
    expect(getPostAuthDestination(false, none)).toBe('/onboarding');
    expect(getPostAuthDestination(false, withNext)).toBe('/onboarding?next=%2Fquotes');
  });

  it('sends a finished user to the page they asked for, or the dashboard', () => {
    expect(getPostAuthDestination(true, withNext)).toBe('/quotes');
    expect(getPostAuthDestination(true, none)).toBe('/dashboard');
  });

  it('honours an explicit paid-plan intention before anything else', () => {
    expect(getPostAuthDestination(true, withPlan)).toBe('/onboarding/plan?plan=professional&billing_interval=annual');
    expect(getPostSetupDestination(withPlan)).toBe('/onboarding/plan?plan=professional&billing_interval=annual');
  });

  it('finishes setup into the workspace when no plan was chosen', () => {
    expect(getPostSetupDestination(withNext)).toBe('/quotes');
    expect(getPostSetupDestination(none)).toBe('/dashboard');
  });
});
