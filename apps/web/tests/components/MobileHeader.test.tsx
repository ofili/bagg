import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobileHeader } from '@/components/shell/HeaderBar';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { renderWithProviders } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

describe('MobileHeader', () => {
  it('keeps the top bar to the workspace, search and notifications', async () => {
    resetNavigation('/dashboard');
    mockFetch([
      { match: 'GET /api/billing/subscription', respond: () => ({ tier: 'free' }) },
      { match: 'GET /api/notifications/unread-count', respond: () => ({ unread_count: 0 }) },
    ]);

    renderWithProviders(<MobileHeader businessName="Ada Studio" />);

    const workspace = await screen.findByRole('button', {
      name: /Current workspace: Ada Studio/,
    });
    expect(workspace).toHaveTextContent('Ada Studio');

    fireEvent.click(workspace);

    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('Current workspace')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Notifications/ })).toBeInTheDocument();

    // The bottom bar's "Me" tab is the only account entry on phones.
    expect(screen.queryByRole('button', { name: 'Account menu' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Appearance/ })).not.toBeInTheDocument();
  });
});
