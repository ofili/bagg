
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneShell } from '@/components/control-plane/ControlPlaneShell';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation, router } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

const principal = {
  id: 'staff-1',
  email: 'ada@bagg.example',
  full_name: 'Ada Obi',
  status: 'active',
};

describe('ControlPlaneShell', () => {
  beforeEach(() => {
    resetNavigation('/control/analytics');
  });

  it('verifies the staff principal before rendering protected content', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Protected analytics content</div>
      </ControlPlaneShell>,
    );

    expect(
      screen.getByText('Verifying staff session…'),
    ).toBeInTheDocument();

    expect(
      await screen.findByText('Protected analytics content'),
    ).toBeInTheDocument();

    expect(screen.getByText('Ada Obi')).toBeInTheDocument();
    expect(screen.getByText('ada@bagg.example')).toBeInTheDocument();

    expect(fetchMock.calls[0].url).toBe(
      '/api/control/v1/auth/me',
    );
  });

  it('redirects an unauthenticated staff session to the expired login state', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => json(
          { detail: 'Staff session expired.' },
          401,
        ),
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Protected analytics content</div>
      </ControlPlaneShell>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=expired&next=%2Fcontrol%2Fanalytics',
      );
    });

    expect(
      screen.queryByText('Protected analytics content'),
    ).not.toBeInTheDocument();
  });

  it('treats forbidden staff access as an expired or invalid session', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => json(
          { detail: 'Staff access denied.' },
          403,
        ),
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Protected analytics content</div>
      </ControlPlaneShell>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=expired&next=%2Fcontrol%2Fanalytics',
      );
    });
  });

  it('redirects service failures to the unavailable login state', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => json(
          { detail: 'Service unavailable.' },
          503,
        ),
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Protected analytics content</div>
      </ControlPlaneShell>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=unavailable',
      );
    });
  });

  it('uses the current staff route as the return destination', async () => {
    resetNavigation('/control/analytics');

    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => json({}, 401),
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Analytics</div>
      </ControlPlaneShell>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=expired&next=%2Fcontrol%2Fanalytics',
      );
    });
  });

  it('logs out through the staff API and returns to staff login', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
      {
        match: 'POST /api/control/v1/auth/logout',
        respond: () => ({ message: 'Signed out.' }),
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Protected analytics content</div>
      </ControlPlaneShell>,
    );

    await screen.findByText('Protected analytics content');

    fireEvent.click(
      screen.getByRole('button', { name: /sign out/i }),
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=signed-out',
      );
    });

    expect(
      fetchMock.calls.some(
        (call) =>
          call.method === 'POST' &&
          call.url === '/api/control/v1/auth/logout',
      ),
    ).toBe(true);

    expect(router.refresh).toHaveBeenCalled();
  });

  it('marks the active analytics navigation item', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Analytics content</div>
      </ControlPlaneShell>,
    );

    const analyticsLink = await screen.findByRole('link', {
      name: 'Analytics',
    });

    expect(analyticsLink.getAttribute('aria-current')).toBe('page');
    expect(analyticsLink.getAttribute('href')).toBe('/control/analytics');
  });

  it('links to staff administration and personal security', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Analytics content</div>
      </ControlPlaneShell>,
    );

    expect(
      (await screen.findByRole('link', { name: 'Staff accounts' })).getAttribute(
        'href',
      ),
    ).toBe('/control/staff');
    expect(
      screen.getByRole('link', { name: 'Settings' }).getAttribute('href'),
    ).toBe('/control/settings');
  });

  it('shows permission-gated pillar links and supports Ctrl+K workspace quick jump', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
      {
        match: 'GET /api/control/v1/me',
        respond: () => ({
          authenticated: true,
          staff: principal,
          access: {
            permissions: [
              'control_plane.analytics.read',
              'workspaces.read',
              'control_plane.operations.read',
              'staff.accounts.manage',
              'audit.platform.read',
            ],
          },
        }),
      },
      {
        match: 'GET /api/control/v1/workspaces',
        respond: () => [
          {
            id: 'ws_acme',
            business_name: 'Acme Studio',
            owner: { email: 'ada@acme.ng' },
          },
        ],
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Analytics content</div>
      </ControlPlaneShell>,
    );

    expect(
      await screen.findByRole('link', { name: 'Workspaces' }),
    ).toHaveAttribute('href', '/control/workspaces');
    expect(
      screen.getByRole('link', { name: 'Operations' }),
    ).toHaveAttribute('href', '/control/operations');
    expect(
      screen.getByRole('link', { name: 'Audit log' }),
    ).toHaveAttribute('href', '/control/audit');

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    const searchInput = await screen.findByLabelText(
      'Jump to a page, workspace, or staff member',
      {},
      { timeout: 3_000 },
    );
    fireEvent.change(searchInput, { target: { value: 'acme' } });

    const workspaceButton = await screen.findByText('Acme Studio');
    fireEvent.click(workspaceButton);

    expect(router.push).toHaveBeenCalledWith(
      '/control/workspaces/ws_acme',
    );
  });

  it('collapses and expands the Control Plane sidebar rail', async () => {
    window.localStorage.removeItem('bagg-control-sidebar-collapsed');

    mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => principal,
      },
    ]);

    render(
      <ControlPlaneShell>
        <div>Analytics content</div>
      </ControlPlaneShell>,
    );

    const collapseBtn = await screen.findByRole('button', {
      name: 'Collapse sidebar',
    });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(collapseBtn);

    const expandBtn = await screen.findByRole('button', {
      name: 'Expand sidebar',
    });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(expandBtn);
    expect(
      await screen.findByRole('button', { name: 'Collapse sidebar' }),
    ).toHaveAttribute('aria-expanded', 'true');
  });
});
