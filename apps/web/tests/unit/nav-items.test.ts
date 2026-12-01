import { describe, expect, it } from 'vitest';

import { CREATE_ITEMS, MONEY_TABS, NAV_ITEMS, matchesPath } from '@/components/mobile/navItems';

describe('matchesPath', () => {
  it('matches the section itself and anything beneath it', () => {
    expect(matchesPath('/invoices', ['/invoices'])).toBe(true);
    expect(matchesPath('/invoices/abc', ['/invoices'])).toBe(true);
    expect(matchesPath('/invoices/new', ['/invoices'])).toBe(true);
  });

  it('does not match a different section that merely starts with the same letters', () => {
    expect(matchesPath('/invoices-archive', ['/invoices'])).toBe(false);
    expect(matchesPath('/clientsfoo', ['/clients'])).toBe(false);
    expect(matchesPath('/', ['/dashboard'])).toBe(false);
  });

  it('matches any one of several prefixes', () => {
    expect(matchesPath('/quotes/1', ['/invoices', '/quotes'])).toBe(true);
    expect(matchesPath('/clients', ['/invoices', '/quotes'])).toBe(false);
  });
});

describe('navigation structure', () => {
  it('has four places, in a stable order', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual(['Home', 'Money', 'Engagements', 'Clients']);
  });

  it('keeps "Money" selected across all four document views', () => {
    const money = NAV_ITEMS.find((item) => item.label === 'Money')!;

    for (const path of ['/invoices', '/quotes/q1', '/receipts', '/recurring-invoices/new', '/invoices/new']) {
      expect(matchesPath(path, money.match), path).toBe(true);
    }

    expect(MONEY_TABS.map((tab) => tab.label)).toEqual(['Invoices', 'Quotes', 'Receipts', 'Recurring']);
  });

  it('never lights up two places at once', () => {
    const everyPath = [
      ...NAV_ITEMS.map((item) => item.href),
      ...MONEY_TABS.map((tab) => tab.href),
      ...CREATE_ITEMS.map((item) => item.href),
    ];

    for (const path of everyPath) {
      const active = NAV_ITEMS.filter((item) => matchesPath(path, item.match));
      expect(active.length, `${path} matches ${active.map((a) => a.label).join(', ')}`).toBeLessThanOrEqual(1);
    }
  });

  it('every nav, tab and create link belongs to exactly one place (nothing is unreachable)', () => {
    for (const item of CREATE_ITEMS) {
      const owners = NAV_ITEMS.filter((nav) => matchesPath(item.href, nav.match));
      expect(owners.length, item.href).toBe(1);
    }
  });

  it('has unique, absolute create links', () => {
    const hrefs = CREATE_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const href of hrefs) expect(href.startsWith('/')).toBe(true);
  });
});
