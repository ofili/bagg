import { describe, expect, it } from 'vitest';

import { shouldShowBottomNav } from '@/components/mobile/bottom-nav-routes';

describe('shouldShowBottomNav', () => {
  it.each([
    '/dashboard',
    '/invoices',
    '/quotes',
    '/receipts',
    '/recurring-invoices',
    '/clients',
    '/clients/contacts', // the contacts directory is a list page
    '/engagements',
    '/settings',
    '/profile',
  ])('shows the tab bar on the list page %s', (path) => {
    expect(shouldShowBottomNav(path)).toBe(true);
  });

  it.each([
    '/invoices/new',
    '/invoices/9f3a',
    '/invoices/9f3a/anything',
    '/quotes/new',
    '/quotes/q-1',
    '/receipts/r-1',
    '/recurring-invoices/new',
    '/recurring-invoices/abc',
    '/clients/new',
    '/clients/c-42',
    '/clients/c-42/edit',
    '/clients/contacts/new',
    '/clients/contacts/ct-1/edit',
  ])('hides it on the full-screen page %s, which owns the bottom of the screen', (path) => {
    expect(shouldShowBottomNav(path)).toBe(false);
  });
});
