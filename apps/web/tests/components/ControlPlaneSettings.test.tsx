import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneSettings } from '@/components/control-plane/ControlPlaneSettings';

import { mockFetch } from '../helpers/fetch';
import { completeStepUp, stepUpRoutes, STEP_UP_PROOF } from '../helpers/step-up';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

const settings = {
  environment: 'test',
  admin_email_domain: 'bagg.example',
  session_hours: 12,
  max_password_failures: 5,
  password_lock_minutes: 30,
  password_reset_minutes: 60,
  owner_recovery_configured: true,
};

function baseRoutes() {
  return [
    {
      match: 'GET /api/control/v1/auth/sessions',
      respond: () => ({ sessions: [] }),
    },
    {
      match: 'GET /api/control/v1/me',
      respond: () => ({
        staff: {
          id: 'staff-owner',
          email: 'owner@bagg.example',
          full_name: 'Platform Owner',
          status: 'active',
        },
        access: {
          roles: ['platform_owner'],
          permissions: [
            'platform.settings.manage',
            'audit.platform.read',
          ],
        },
      }),
    },
    {
      match: 'GET /api/control/v1/settings',
      respond: () => settings,
    },
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ControlPlaneSettings', () => {
  it('shows the effective security policy and saves only changed values', async () => {
    const fetchMock = mockFetch([
      ...baseRoutes(),
      {
        match: 'PATCH /api/control/v1/settings',
        respond: () => ({ ...settings, session_hours: 24 }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneSettings />);

    expect(
      await screen.findByText('Platform security policy'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Staff session lifetime/)).toHaveValue(
      12,
    );
    expect(
      screen.getByLabelText(/Failed attempts before lockout/),
    ).toHaveValue(5);

    fireEvent.change(screen.getByLabelText(/Staff session lifetime/), {
      target: { value: '24' },
    });
    fireEvent.change(screen.getByLabelText(/Reason for change/), {
      target: { value: 'Tighten the staff session policy.' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Save security policy' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText('Platform security settings updated.'),
    ).toBeInTheDocument();

    const patchCall = fetchMock.calls.find(
      (call) => call.method === 'PATCH',
    );
    const body = JSON.parse(String(patchCall?.init?.body));

    expect(body).toEqual({
      session_hours: 24,
      reason: 'Tighten the staff session policy.',
    });
    expect(
      new Headers(patchCall?.init?.headers).get(
        'X-Admin-Step-Up-Proof',
      ),
    ).toBe(STEP_UP_PROOF);
    expect(screen.getByLabelText(/Staff session lifetime/)).toHaveValue(
      24,
    );
  });

  it('requires a reason and at least one changed setting', async () => {
    const fetchMock = mockFetch(baseRoutes());

    render(<ControlPlaneSettings />);

    await screen.findByText('Platform security policy');

    fireEvent.submit(
      screen
        .getByRole('button', { name: 'Save security policy' })
        .closest('form') as HTMLFormElement,
    );

    expect(
      await screen.findByText(
        'Enter a reason of at least 5 characters for the audit trail.',
      ),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Reason for change/), {
      target: { value: 'Reviewing policy without edits.' },
    });
    fireEvent.submit(
      screen
        .getByRole('button', { name: 'Save security policy' })
        .closest('form') as HTMLFormElement,
    );

    expect(
      await screen.findByText(
        'Change at least one setting before saving.',
      ),
    ).toBeInTheDocument();
    expect(
      fetchMock.calls.some((call) => call.method === 'PATCH'),
    ).toBe(false);
  });

  it('does not load or render editable settings without permission', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/sessions',
        respond: () => ({ sessions: [] }),
      },
      {
        match: 'GET /api/control/v1/me',
        respond: () => ({
          staff: {
            id: 'staff-analyst',
            email: 'analyst@bagg.example',
            full_name: 'Analyst',
            status: 'active',
          },
          access: {
            roles: ['analyst'],
            permissions: ['analytics.read'],
          },
        }),
      },
    ]);

    render(<ControlPlaneSettings />);

    expect(
      await screen.findByText(/Signed in as Analyst/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Platform security policy'),
    ).not.toBeInTheDocument();
    expect(
      fetchMock.calls.some(
        (call) => call.url === '/api/control/v1/settings',
      ),
    ).toBe(false);
  });
});
