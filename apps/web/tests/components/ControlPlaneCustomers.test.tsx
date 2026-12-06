import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneCustomers } from '@/components/control-plane/ControlPlaneCustomers';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneCustomers', () => {
  beforeEach(() => {
    resetNavigation('/control/customers');
  });

  it('lists customers and filters by search query', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/customers',
        respond: (url) => {
          if (url.includes('q=ada')) {
            return [
              {
                id: 'usr_ada',
                email: 'ada@acme.ng',
                full_name: 'Ada Obi',
                phone: null,
                is_active: true,
                created_at: '2026-12-01T10:00:00Z',
                workspace_count: 1,
              },
            ];
          }
          return [];
        },
      },
    ]);

    render(<ControlPlaneCustomers />);

    expect(
      await screen.findByText('No customers match this search.'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/search customers/i), {
      target: { value: 'ada' },
    });
    fireEvent.click(screen.getByRole('button', { name: /search/i }));

    expect(await screen.findByText('Ada Obi')).toBeInTheDocument();
    expect(
      screen
        .getByRole('link', { name: 'Inspect customer' })
        .getAttribute('href'),
    ).toBe('/control/customers/usr_ada');

    await waitFor(() => {
      expect(
        fetchMock.calls.some((call) =>
          call.url.includes('/api/control/v1/customers?q=ada'),
        ),
      ).toBe(true);
    });
  });
});
