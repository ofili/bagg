import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneWorkspaces } from '@/components/control-plane/ControlPlaneWorkspaces';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneWorkspaces', () => {
  beforeEach(() => {
    resetNavigation('/control/workspaces');
  });

  it('lists workspaces and filters by search query', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/workspaces',
        respond: (url) => {
          if (url.includes('q=acme')) {
            return [
              {
                id: 'ws_acme',
                name: 'Acme',
                business_name: 'Acme Studio',
                country: 'NG',
                default_currency: 'NGN',
                tier: 'creator_pro',
                onboarding_completed: true,
                created_at: '2026-12-01T10:00:00Z',
                owner: {
                  id: 'usr_1',
                  email: 'ada@acme.ng',
                  full_name: 'Ada',
                  is_active: true,
                },
              },
            ];
          }
          return [];
        },
      },
    ]);

    render(<ControlPlaneWorkspaces />);

    expect(
      await screen.findByText('No workspaces match this search.'),
    ).toBeInTheDocument();

    fireEvent.change(
      screen.getByLabelText(/search workspaces/i),
      { target: { value: 'acme' } },
    );
    fireEvent.click(screen.getByRole('button', { name: /search/i }));

    expect(
      await screen.findByText('Acme Studio'),
    ).toBeInTheDocument();

    expect(
      screen
        .getByRole('link', { name: 'Inspect workspace' })
        .getAttribute('href'),
    ).toBe('/control/workspaces/ws_acme');

    await waitFor(() => {
      expect(
        fetchMock.calls.some((call) =>
          call.url.includes('/api/control/v1/workspaces?q=acme'),
        ),
      ).toBe(true);
    });
  });
});
