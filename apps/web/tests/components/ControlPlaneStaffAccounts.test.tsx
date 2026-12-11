import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneStaffAccounts } from '@/components/control-plane/ControlPlaneStaffAccounts';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { completeStepUp, stepUpRoutes } from '../helpers/step-up';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

const principal = {
  id: 'staff-owner',
  email: 'owner@bagg.app',
  full_name: 'Platform Owner',
  status: 'active',
};

const directory = [
  {
    id: 'staff-support',
    email: 'support@bagg.app',
    full_name: 'Support Agent',
    status: 'active',
    invited_at: '2026-11-01T09:00:00Z',
    activated_at: '2026-11-01T10:00:00Z',
    suspended_at: null,
    disabled_at: null,
    created_at: '2026-11-01T09:00:00Z',
    roles: ['support'],
  },
  {
    id: 'staff-finance',
    email: 'finance@bagg.app',
    full_name: 'Finance Lead',
    status: 'suspended',
    invited_at: '2026-10-01T09:00:00Z',
    activated_at: '2026-10-01T10:00:00Z',
    suspended_at: '2026-12-01T12:00:00Z',
    disabled_at: null,
    created_at: '2026-10-01T09:00:00Z',
    roles: ['finance'],
  },
  {
    id: 'staff-owner',
    email: 'owner@bagg.app',
    full_name: 'Platform Owner',
    status: 'active',
    invited_at: '2026-01-01T09:00:00Z',
    activated_at: '2026-01-01T10:00:00Z',
    suspended_at: null,
    disabled_at: null,
    created_at: '2026-01-01T09:00:00Z',
    roles: ['platform_owner'],
  },
];

function baseRoutes() {
  return [
    {
      match: 'GET /api/control/v1/auth/me',
      respond: () => principal,
    },
    {
      match: 'GET /api/control/v1/staff/accounts',
      respond: () => directory,
    },
  ];
}

describe('ControlPlaneStaffAccounts', () => {
  beforeEach(() => {
    resetNavigation('/control/staff');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists staff with their status and assigned roles, and hides self actions', async () => {
    mockFetch(baseRoutes());

    render(<ControlPlaneStaffAccounts />);

    expect(await screen.findByText('support@bagg.app')).toBeInTheDocument();
    expect(screen.getByText('finance@bagg.app')).toBeInTheDocument();
    expect(screen.getByText('Roles: support')).toBeInTheDocument();
    expect(screen.getByText('Roles: finance')).toBeInTheDocument();
    expect(screen.getByText('Suspended')).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();

    // Three accounts: only the two non-self rows expose destructive actions.
    expect(
      screen.getAllByRole('button', { name: 'Suspend' }),
    ).toHaveLength(1);
  });

  it('invites a staff member with the default support role', async () => {
    const fetchMock = mockFetch([
      ...baseRoutes(),
      {
        match: 'POST /api/control/v1/staff/accounts/invite',
        respond: () => ({
          ...directory[0],
          id: 'staff-new',
          email: 'new-staff@bagg.app',
          full_name: 'New Staff',
        }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneStaffAccounts />);

    await screen.findByText('support@bagg.app');

    fireEvent.change(screen.getByLabelText(/Staff email/), {
      target: { value: '  New-Staff@Bagg.App ' },
    });
    fireEvent.change(screen.getByLabelText(/^Full name/), {
      target: { value: 'New Staff' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send invitation/ }));

    await completeStepUp();

    expect(
      await screen.findByText(/Invitation sent to new-staff@bagg\.app/),
    ).toBeInTheDocument();

    const body = JSON.parse(
      String(
        fetchMock.calls.find(
          (call) => call.url === '/api/control/v1/staff/accounts/invite',
        )?.init?.body,
      ),
    );

    expect(body).toEqual({
      email: 'new-staff@bagg.app',
      full_name: 'New Staff',
      role_key: 'support',
      reason: null,
    });
  });

  it('suspends a staff member after confirmation and reloads the directory', async () => {
    const fetchMock = mockFetch([
      ...baseRoutes(),
      {
        match: 'POST /api/control/v1/staff/accounts/staff-support/suspend',
        respond: () => ({ message: 'Staff access has been suspended.' }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneStaffAccounts />);

    await screen.findByText('support@bagg.app');
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));

    expect(window.confirm).toHaveBeenCalledWith(
      'Suspend support@bagg.app? Their sessions will end immediately.',
    );

    await completeStepUp();

    expect(
      await screen.findByText(
        'Staff access suspended: Staff access has been suspended.',
      ),
    ).toBeInTheDocument();

    expect(
      fetchMock.calls.filter(
        (call) =>
          call.method === 'GET' &&
          call.url.startsWith('/api/control/v1/staff/accounts'),
      ).length,
    ).toBeGreaterThanOrEqual(2);

    const suspendCall = fetchMock.calls.find(
      (call) =>
        call.url ===
        '/api/control/v1/staff/accounts/staff-support/suspend',
    );
    expect(
      new Headers(suspendCall?.init?.headers).get(
        'X-Admin-Step-Up-Proof',
      ),
    ).toBeTruthy();
  });

  it('shows the server reason when an action is refused', async () => {
    mockFetch([
      ...baseRoutes(),
      {
        match: 'POST /api/control/v1/staff/accounts/staff-finance/reactivate',
        respond: () =>
          json(
            { detail: 'The final active Platform Owner cannot be suspended or disabled.' },
            409,
          ),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneStaffAccounts />);

    await screen.findByText('finance@bagg.app');
    fireEvent.click(
      screen.getByRole('button', { name: 'Reactivate' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText(
        'The final active Platform Owner cannot be suspended or disabled.',
      ),
    ).toBeInTheDocument();
  });

  it('uses database roles for invites and shows effective staff access', async () => {
    mockFetch([
      ...baseRoutes(),
      {
        match: 'GET /api/control/v1/staff/roles/access/staff-support',
        respond: () => ({
          access: {
            roles: ['support'],
            permissions: ['workspaces.read'],
            platform: {
              roles: ['support'],
              permissions: ['workspaces.read'],
            },
            workspaces: [
              {
                workspace_id: 'ws-1',
                roles: ['support'],
                permissions: ['workspaces.read'],
              },
            ],
          },
        }),
      },
      {
        match: 'GET /api/control/v1/staff/roles/assignments',
        respond: () => [],
      },
      {
        match: 'GET /api/control/v1/staff/roles',
        respond: () => [
          {
            id: 'role-support',
            key: 'support',
            name: 'Customer Operations',
            description: 'Customer support.',
            is_system: true,
            permissions: ['workspaces.read'],
          },
          {
            id: 'role-auditor',
            key: 'custom_auditor',
            name: 'Custom Auditor',
            description: 'Read-only auditor created in the database.',
            is_system: false,
            permissions: ['audit.platform.read'],
          },
        ],
      },
    ]);

    render(<ControlPlaneStaffAccounts />);

    await screen.findByText('support@bagg.app');

    fireEvent.click(
      screen.getByRole('combobox', { name: 'Role' }),
    );

    expect(
      screen.getByRole('option', { name: 'Custom Auditor' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('option', { name: 'Customer Operations' }),
    );

    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'View effective access',
      })[0],
    );

    expect(await screen.findByText(/Workspace grants:/)).toBeInTheDocument();
    expect(screen.getByText(/ws-1 \(support\)/)).toBeInTheDocument();
    expect(screen.getByText(/workspaces\.read/)).toBeInTheDocument();
  });
});
