import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocTabs } from '@/components/mobile/DocTabs';
import { SidebarNavigation } from '@/components/shell/SidebarNavigation';

import { resetNavigation, navState } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

describe('SidebarNavigation (tablet and desktop)', () => {
  beforeEach(() => resetNavigation());

  const nav = () => screen.getByRole('navigation', { name: 'Main navigation' });

  it('shows the same four places as the phone tab bar', () => {
    render(<SidebarNavigation pathname="/dashboard" collapsed={false} />);

    expect(within(nav()).getAllByRole('link').map((a) => a.textContent)).toEqual([
      'Home',
      'Money',
      'Engagements',
      'Clients',
    ]);
  });

  it.each([
    ['/invoices', 'Money'],
    ['/quotes/q-1', 'Money'],
    ['/receipts', 'Money'],
    ['/recurring-invoices/new', 'Money'],
    ['/engagements/e-1/expenses', 'Engagements'],
    ['/clients/c-1', 'Clients'],
    ['/dashboard', 'Home'],
  ])('on %s, only "%s" is current', (pathname, label) => {
    render(<SidebarNavigation pathname={pathname} collapsed={false} />);

    const current = within(nav())
      .getAllByRole('link')
      .filter((a) => a.getAttribute('aria-current') === 'page');

    expect(current.map((a) => a.getAttribute('aria-label'))).toEqual([label]);
  });

  it('keeps accessible names and tooltips when collapsed to icons', () => {
    render(<SidebarNavigation pathname="/clients" collapsed />);

    const money = within(nav()).getByRole('link', { name: 'Money' });
    expect(money).toHaveAttribute('title', 'Money');
    expect(money).not.toHaveTextContent('Money'); // icon only
  });

  it('never probes or links to the separate staff control plane', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    render(<SidebarNavigation pathname="/dashboard" collapsed={false} />);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('link', { name: /control plane/i }),
    ).not.toBeInTheDocument();
  });
});

describe('DocTabs (Money views, every screen size)', () => {
  beforeEach(() => resetNavigation());

  it('offers invoices, quotes, receipts and recurring schedules', () => {
    navState.pathname = '/invoices';
    render(<DocTabs />);

    const tabs = within(screen.getByRole('navigation', { name: 'Documents' })).getAllByRole('link');

    expect(tabs.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Invoices', '/invoices'],
      ['Quotes', '/quotes'],
      ['Receipts', '/receipts'],
      ['Recurring', '/recurring-invoices'],
    ]);
  });

  it.each([
    ['/invoices', 'Invoices'],
    ['/quotes', 'Quotes'],
    ['/receipts', 'Receipts'],
    ['/recurring-invoices', 'Recurring'],
  ])('marks %s as the current view', (pathname, label) => {
    navState.pathname = pathname;
    render(<DocTabs />);

    const current = screen.getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page');
    expect(current.map((a) => a.textContent)).toEqual([label]);
  });

  it('is no longer hidden on larger screens', () => {
    navState.pathname = '/invoices';
    render(<DocTabs />);

    expect(screen.getByRole('navigation', { name: 'Documents' }).className).not.toContain('sm:hidden');
  });
});
