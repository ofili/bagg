// apps/web/tests/components/AcceptInvitationPage.test.tsx

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AcceptInvitationPage from '@/app/invite/accept/page';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation, router } from '../helpers/navigation';

vi.mock(
  'next/navigation',
  async () => (await import('../helpers/navigation')).navigationMock,
);

const TOKEN = 'invitation-token-123';

const signedInRoute: FetchRoute = {
  match: 'GET /api/auth/me',
  respond: () => ({
    user: {
      id: 'user-123',
      email: 'ada@example.com',
    },
  }),
};

const signedOutRoute: FetchRoute = {
  match: 'GET /api/auth/me',
  respond: () => json({ detail: 'Not authenticated.' }, 401),
};

const acceptedRoute: FetchRoute = {
  match: 'POST /api/team/invitations/accept',
  respond: () => ({
    workspace_id: 'workspace-123',
    membership_id: 'membership-123',
    role: 'member',
    message: 'You have joined the workspace.',
  }),
};

describe('AcceptInvitationPage', () => {
  beforeEach(() => {
    resetNavigation('/invite/accept');
    navState.search = `token=${encodeURIComponent(TOKEN)}`;
  });

  it('shows the incomplete-link state when no token is provided', async () => {
    navState.search = '';

    mockFetch([]);

    render(<AcceptInvitationPage />);

    expect(
      await screen.findByText(/invitation link is incomplete/i),
    ).toBeInTheDocument();
  });

  it('offers login and signup while signed out', async () => {
    mockFetch([signedOutRoute]);

    render(<AcceptInvitationPage />);

    expect(
      await screen.findByRole('link', { name: /Sign in to accept/ }),
    ).toHaveAttribute(
      'href',
      `/login?invite=${encodeURIComponent(TOKEN)}`,
    );

    expect(
      screen.getByRole('link', { name: /Create an account/ }),
    ).toHaveAttribute(
      'href',
      `/signup?invite=${encodeURIComponent(TOKEN)}`,
    );
  });

  it('accepts the invitation for an authenticated user', async () => {
    const fetchMock = mockFetch([signedInRoute, acceptedRoute]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    await waitFor(() => {
      expect(
        fetchMock.calls.some(
          (call) => call.url === '/api/team/invitations/accept',
        ),
      ).toBe(true);
    });

    const request = fetchMock.calls.find(
      (call) => call.url === '/api/team/invitations/accept',
    );

    expect(request?.method).toBe('POST');
    expect(request?.init?.credentials).toBe('include');
    expect(JSON.parse(String(request?.init?.body))).toEqual({
      token: TOKEN,
    });

    expect(
      await screen.findByText('You have joined the workspace.'),
    ).toBeInTheDocument();
  });

  it('does not attempt acceptance when the session check fails with a server error', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/auth/me',
        respond: () => json({ detail: 'Service unavailable.' }, 503),
      },
    ]);

    render(<AcceptInvitationPage />);

    expect(
      await screen.findByText('Service unavailable.'),
    ).toBeInTheDocument();

    expect(
      fetchMock.calls.some(
        (call) => call.url === '/api/team/invitations/accept',
      ),
    ).toBe(false);
  });

  it('displays the server reason when the invitation has expired', async () => {
    mockFetch([
      signedInRoute,
      {
        match: 'POST /api/team/invitations/accept',
        respond: () =>
          json(
            { detail: 'This invitation has expired.' },
            400,
          ),
      },
    ]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    expect(
      await screen.findByText('This invitation has expired.'),
    ).toBeInTheDocument();
  });

  it('displays the server reason when the invitation was revoked', async () => {
    mockFetch([
      signedInRoute,
      {
        match: 'POST /api/team/invitations/accept',
        respond: () =>
          json(
            { detail: 'This invitation is no longer pending.' },
            400,
          ),
      },
    ]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    expect(
      await screen.findByText(
        'This invitation is no longer pending.',
      ),
    ).toBeInTheDocument();
  });

  it('displays the server reason when the signed-in email does not match', async () => {
    mockFetch([
      signedInRoute,
      {
        match: 'POST /api/team/invitations/accept',
        respond: () =>
          json(
            {
              detail:
                'Sign in using the email address to which this invitation was sent.',
            },
            403,
          ),
      },
    ]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    expect(
      await screen.findByText(
        'Sign in using the email address to which this invitation was sent.',
      ),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('link', { name: /Switch account/ }),
    ).toHaveAttribute(
      'href',
      `/login?invite=${encodeURIComponent(TOKEN)}`,
    );
  });

  it('displays the server reason when team entitlement is unavailable', async () => {
    mockFetch([
      signedInRoute,
      {
        match: 'POST /api/team/invitations/accept',
        respond: () =>
          json(
            {
              detail:
                'Team access is not available for this workspace plan.',
            },
            403,
          ),
      },
    ]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    expect(
      await screen.findByText(
        'Team access is not available for this workspace plan.',
      ),
    ).toBeInTheDocument();
  });

  it('does not show an acceptance action while signed out', async () => {
    mockFetch([signedOutRoute]);

    render(<AcceptInvitationPage />);

    await screen.findByRole('link', { name: /Sign in to accept/ });

    expect(
      screen.queryByRole('button', { name: /Accept invitation/ }),
    ).not.toBeInTheDocument();
  });

  it('does not redirect to the dashboard until acceptance succeeds', async () => {
    mockFetch([
      signedInRoute,
      {
        match: 'POST /api/team/invitations/accept',
        respond: () =>
          json({ detail: 'This invitation is no longer pending.' }, 400),
      },
    ]);

    render(<AcceptInvitationPage />);

    fireEvent.click(
      await screen.findByRole('button', { name: /Accept invitation/ }),
    );

    await screen.findByText(
      'This invitation is no longer pending.',
    );

    expect(router.replace).not.toHaveBeenCalled();
  });
});