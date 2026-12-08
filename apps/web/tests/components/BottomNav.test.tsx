import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BottomNav } from '@/components/mobile/BottomNav';
import { CREATE_ITEMS } from '@/components/mobile/navItems';
import { ThemeProvider } from '@/components/theme/theme-provider';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation, router } from '../helpers/navigation';
import { createTestQueryClient, renderWithProviders } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const ME = {
  user: { full_name: 'Ada Obi', email: 'ada@example.com', avatar_url: null },
  workspace: { business_name: 'Ada Studio' },
};

function setup(pathname = '/dashboard', overdue: { overdue_count?: number }[] = []) {
  resetNavigation(pathname);

  return mockFetch([
    { match: 'GET /api/invoices/metrics', respond: () => overdue },
    { match: 'GET /api/auth/me', respond: () => ME },
    { match: 'POST /api/auth/logout', respond: () => json({ ok: true }) },
  ]);
}

const tabBar = () => screen.getByRole('navigation', { name: 'Main navigation' });

function renderNav(client?: ReturnType<typeof createTestQueryClient>) {
  return renderWithProviders(
    <ThemeProvider>
      <BottomNav />
    </ThemeProvider>,
    client,
  );
}

describe('BottomNav (phones)', () => {
  beforeEach(() => resetNavigation());

  it('has four slots and a create button: Home, Money, +, Clients, Me', () => {
    setup();
    renderNav();

    const items = within(tabBar()).getAllByRole('listitem');
    expect(items).toHaveLength(5);

    expect(within(tabBar()).getByRole('link', { name: /Home/ })).toHaveAttribute('href', '/dashboard');
    expect(within(tabBar()).getByRole('link', { name: /Money/ })).toHaveAttribute('href', '/invoices');
    expect(within(tabBar()).getByRole('link', { name: /Clients/ })).toHaveAttribute('href', '/clients');
    expect(within(tabBar()).getByRole('button', { name: 'Create' })).toBeInTheDocument();
    expect(within(tabBar()).getByRole('button', { name: /Me/ })).toBeInTheDocument();
  });

  it('does not crowd the bar with an Engagements tab (it lives under Me on phones)', () => {
    setup();
    renderNav();

    expect(within(tabBar()).queryByRole('link', { name: /Engagements/ })).not.toBeInTheDocument();
  });

  it.each(['/invoices', '/quotes', '/receipts', '/recurring-invoices'])(
    'marks Money as the current page on %s',
    (path) => {
      setup(path);
      renderNav();

      expect(within(tabBar()).getByRole('link', { name: /Money/ })).toHaveAttribute('aria-current', 'page');
      expect(within(tabBar()).getByRole('link', { name: /Home/ })).not.toHaveAttribute('aria-current');
    },
  );

  it('marks Clients on /clients and Home on /dashboard', () => {
    setup('/clients');
    const { unmount } = renderNav();
    expect(within(tabBar()).getByRole('link', { name: /Clients/ })).toHaveAttribute('aria-current', 'page');
    unmount();

    setup('/dashboard');
    renderNav();
    expect(within(tabBar()).getByRole('link', { name: /Home/ })).toHaveAttribute('aria-current', 'page');
  });

  it.each(['/invoices/new', '/invoices/abc', '/quotes/q-1', '/clients/new', '/clients/c-1'])(
    'steps aside on the full-screen page %s',
    (path) => {
      setup(path);
      renderNav();

      expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
    },
  );

  it('badges Money with the overdue count, adding up every currency', async () => {
    setup('/dashboard', [{ overdue_count: 2 }, { overdue_count: 1 }, {}]);
    renderNav();

    const money = within(tabBar()).getByRole('link', { name: /Money/ });
    await waitFor(() => expect(money).toHaveTextContent('3 overdue'));
  });

  it('shows 9+ rather than a wide number, but still announces the true count', async () => {
    setup('/dashboard', [{ overdue_count: 14 }]);
    renderNav();

    const money = within(tabBar()).getByRole('link', { name: /Money/ });
    await waitFor(() => expect(money).toHaveTextContent('14 overdue'));
    expect(within(money).getByText('9+')).toBeInTheDocument();
  });

  it('shows no badge when nothing is overdue or the count cannot be loaded', async () => {
    resetNavigation('/dashboard');
    mockFetch([
      { match: 'GET /api/invoices/metrics', respond: () => json({}, 500) },
      { match: 'GET /api/auth/me', respond: () => ME },
    ]);
    renderNav();

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(within(tabBar()).getByRole('link', { name: /Money/ })).not.toHaveTextContent('overdue');
  });

  it('lists every create action in the + sheet', async () => {
    setup();
    renderNav();

    fireEvent.click(within(tabBar()).getByRole('button', { name: 'Create' }));

    const sheet = await screen.findByRole('dialog');
    for (const item of CREATE_ITEMS) {
      expect(within(sheet).getByRole('link', { name: item.label })).toHaveAttribute('href', item.href);
    }
  });

  it('opens the account sheet with Engagements first, then the account links', async () => {
    setup();
    renderNav();

    fireEvent.click(within(tabBar()).getByRole('button', { name: /Me/ }));

    const sheet = await screen.findByRole('dialog');
    const items = within(sheet).getAllByRole('menuitem').map((el) => el.textContent);

    expect(items).toEqual(['Engagements', 'Profile', 'Workspace settings', 'Plan and billing', 'Log out']);
    expect(within(sheet).getByRole('menuitem', { name: 'Engagements' })).toHaveAttribute('href', '/engagements');
    await waitFor(() => expect(within(sheet).getByText('ada@example.com')).toBeInTheDocument());
  });

  it('changes the appearance from the account sheet', async () => {
    setup();
    renderNav();

    fireEvent.click(within(tabBar()).getByRole('button', { name: /Me/ }));

    const sheet = await screen.findByRole('dialog');
    const appearance = within(sheet).getByRole('radiogroup', { name: 'Appearance' });

    expect(within(appearance).getByRole('radio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    fireEvent.click(within(appearance).getByRole('radio', { name: 'Dark' }));

    expect(within(appearance).getByRole('radio', { name: 'Dark' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('logs out, forgets cached data and returns to /login', async () => {
    const fetchMock = setup();
    const client = createTestQueryClient();
    client.setQueryData(['table', '/invoices', 'page=1'], { items: [{ id: 'secret' }] });

    renderNav(client);
    fireEvent.click(within(tabBar()).getByRole('button', { name: /Me/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));

    expect(fetchMock.calls.some((c) => c.method === 'POST' && c.url === '/api/auth/logout')).toBe(true);
    // No invoices or other documents left in memory for the next person.
    // (The mounted menu may ask for its own profile again; after sign-out the
    // server answers that with a 401, so nothing personal comes back.)
    const documents = client.getQueryCache().getAll().filter((query) => query.queryKey[0] === 'table');
    expect(documents).toHaveLength(0);
  });
});
