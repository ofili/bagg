import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneAccountSecurity } from '@/components/control-plane/ControlPlaneAccountSecurity';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation, router } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

const sessions = {
  sessions: [
    {
      id: 'session-current',
      created_at: '2026-12-06T09:00:00Z',
      expires_at: '2026-12-06T17:00:00Z',
      last_seen_at: '2026-12-06T10:15:00Z',
      ip_address: '203.0.113.10',
      user_agent: 'Firefox on macOS',
      current: true,
    },
    {
      id: 'session-other',
      created_at: '2026-12-05T18:00:00Z',
      expires_at: '2026-12-06T18:00:00Z',
      last_seen_at: null,
      ip_address: '198.51.100.4',
      user_agent: 'Safari on iPhone',
      current: false,
    },
  ],
};

describe('ControlPlaneAccountSecurity', () => {
  beforeEach(() => {
    resetNavigation('/control/account/security');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('marks the current staff session and lists the others', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/sessions',
        respond: () => sessions,
      },
    ]);

    render(<ControlPlaneAccountSecurity />);

    expect(await screen.findByText('This device')).toBeInTheDocument();
    expect(screen.getByText('203.0.113.10')).toBeInTheDocument();
    expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    expect(
      screen.getByText(/Last seen Never/),
    ).toBeInTheDocument();
  });

  it('signs out every other session after confirmation', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/sessions',
        respond: () => sessions,
      },
      {
        match: 'POST /api/control/v1/auth/sessions/revoke-others',
        respond: () => ({
          message: '1 other staff session was signed out.',
        }),
      },
    ]);

    render(<ControlPlaneAccountSecurity />);

    await screen.findByText('This device');
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out other sessions' }),
    );

    expect(
      await screen.findByText('1 other staff session was signed out.'),
    ).toBeInTheDocument();

    expect(
      fetchMock.calls.filter(
        (call) =>
          call.method === 'GET' &&
          call.url === '/api/control/v1/auth/sessions',
      ),
    ).toHaveLength(2);
  });

  it('returns to the sign-in page after signing out the current session', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/auth/sessions',
        respond: () => sessions,
      },
      {
        match: 'DELETE /api/control/v1/auth/sessions/session-current',
        respond: () => ({ message: 'Staff session signed out.' }),
      },
    ]);

    render(<ControlPlaneAccountSecurity />);

    await screen.findByText('This device');
    fireEvent.click(screen.getAllByRole('button', { name: 'Sign out' })[0]);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/control/login?reason=signed-out',
      ),
    );
  });

  it('regenerates recovery codes and shows the replacements once', async () => {
    const codes = Array.from(
      { length: 10 },
      (_, index) => `recovery-code-${index + 1}`,
    );
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/sessions',
        respond: () => sessions,
      },
      {
        match: 'POST /api/control/v1/auth/recovery-codes/regenerate',
        respond: () => ({ recovery_codes: codes }),
      },
    ]);

    render(<ControlPlaneAccountSecurity />);

    await screen.findByText('This device');

    const codeInputs = screen.getAllByLabelText(/Authenticator code/);
    fireEvent.change(codeInputs[codeInputs.length - 1], {
      target: { value: '123456' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Generate new recovery codes/ }),
    );

    expect(
      await screen.findByText('New recovery codes'),
    ).toBeInTheDocument();
    expect(screen.getByText('recovery-code-10')).toBeInTheDocument();

    const body = JSON.parse(
      String(
        fetchMock.calls.find(
          (call) =>
            call.url === '/api/control/v1/auth/recovery-codes/regenerate',
        )?.init?.body,
      ),
    );

    expect(body).toEqual({ code: '123456' });
  });
});
