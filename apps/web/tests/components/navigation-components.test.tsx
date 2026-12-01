import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocTabs } from '@/components/mobile/DocTabs';
import { SidebarNavigation } from '@/components/shell/SidebarNavigation';

import { json, mockFetch } from '../helpers/fetch';
import { navState, resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

describe('SidebarNavigation (tablet and desktop)', () => {
  beforeEach(() => resetNavigation());

  const nav = () => screen.getByRole('navigation', { name: 'Main navigation' });

  it('shows the same four places as the phone tab bar', () => {
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({}, 403) }]);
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
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({}, 403) }]);
    render(<SidebarNavigation pathname={pathname} collapsed={false} />);

    const current = within(nav())
      .getAllByRole('link')
      .filter((a) => a.getAttribute('aria-current') === 'page');

    expect(current.map((a) => a.getAttribute('aria-label'))).toEqual([label]);
  });

  it('keeps accessible names and tooltips when collapsed to icons', () => {
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({}, 403) }]);
    render(<SidebarNavigation pathname="/clients" collapsed />);

    const money = within(nav()).getByRole('link', { name: 'Money' });
    expect(money).toHaveAttribute('title', 'Money');
    expect(money).not.toHaveTextContent('Money'); // icon only
  });

  it('shows the Control plane link only to people the server allows', async () => {
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({ role: 'admin' }) }]);
    render(<SidebarNavigation pathname="/dashboard" collapsed={false} />);

    expect(await screen.findByRole('link', { name: 'Control plane' })).toHaveAttribute(
      'href',
      '/control-plane/analytics',
    );
  });

  it('hides it for everyone else, including when the check fails outright', async () => {
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({}, 403) }]);
    const { unmount } = render(<SidebarNavigation pathname="/dashboard" collapsed={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('link', { name: 'Control plane' })).not.toBeInTheDocument();
    unmount();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<SidebarNavigation pathname="/dashboard" collapsed={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('link', { name: 'Control plane' })).not.toBeInTheDocument();
  });

  it('lights up Control plane while on its pages', async () => {
    mockFetch([{ match: 'GET /api/control-plane/me', respond: () => json({}) }]);
    render(<SidebarNavigation pathname="/control-plane/analytics" collapsed={false} />);

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Control plane' })).toHaveAttribute('aria-current', 'page'),
    );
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
