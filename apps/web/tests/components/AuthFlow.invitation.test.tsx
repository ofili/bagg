// apps/web/tests/components/AuthFlow.invitation.test.tsx

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthFlow } from '@/components/auth/AuthFlow';

import { mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation, router } from '../helpers/navigation';

vi.mock(
  'next/navigation',
  async () => (await import('../helpers/navigation')).navigationMock,
);

const magicLinkRoute: FetchRoute = {
  match: 'POST /api/auth/magic-link',
  respond: () => ({ message: 'sent' }),
};

const verifyRoute: FetchRoute = {
  match: 'POST /api/auth/verify',
  respond: () => ({
    workspace: {
      onboarding_completed: true,
    },
  }),
};

async function completeAuthentication(
  mode: 'login' | 'signup',
  email = 'ada@example.com',
) {
  render(<AuthFlow mode={mode} />);

  if (mode === 'signup') {
    fireEvent.change(screen.getByLabelText(/Your full name/), {
      target: { value: 'Ada Obi' },
    });
  }

  fireEvent.change(screen.getByLabelText(/Email address/), {
    target: { value: email },
  });

  fireEvent.click(
    screen.getByRole('button', {
      name: mode === 'signup' ? /Create account/ : /Send me a code/,
    }),
  );

  await screen.findByLabelText(/6-digit code/);

  fireEvent.change(screen.getByLabelText(/6-digit code/), {
    target: { value: '123456' },
  });
}

describe('AuthFlow invitation continuation', () => {
  beforeEach(() => {
    resetNavigation('/login');
    navState.search = 'invite=invitation-token-123';
  });

  it('returns an authenticated existing user to the invitation', async () => {
    const fetchMock = mockFetch([magicLinkRoute, verifyRoute]);

    await completeAuthentication('login');

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/invite/accept?token=invitation-token-123',
      );
    });

    const verification = fetchMock.calls.find(
      (call) => call.url === '/api/auth/verify',
    );

    expect(verification?.init?.credentials).toBe('include');
    expect(JSON.parse(String(verification?.init?.body))).toMatchObject({
      email: 'ada@example.com',
      code: '123456',
      intent: 'login',
    });
  });

  it('returns a newly registered user to the invitation instead of onboarding', async () => {
    const fetchMock = mockFetch([
      magicLinkRoute,
      {
        match: 'POST /api/auth/verify',
        respond: () => ({
          workspace: {
            onboarding_completed: false,
          },
        }),
      },
    ]);

    await completeAuthentication('signup');

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/invite/accept?token=invitation-token-123',
      );
    });

    const verification = fetchMock.calls.find(
      (call) => call.url === '/api/auth/verify',
    );

    expect(JSON.parse(String(verification?.init?.body))).toMatchObject({
      email: 'ada@example.com',
      code: '123456',
      intent: 'signup',
      full_name: 'Ada Obi',
    });
  });

  it('preserves an invitation token containing URL-sensitive characters', async () => {
    navState.search = 'invite=token%2Bwith%2Freserved%3Dchars';

    mockFetch([magicLinkRoute, verifyRoute]);

    await completeAuthentication('login');

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/invite/accept?token=token%2Bwith%2Freserved%3Dchars',
      );
    });
  });

  it('uses the normal post-auth destination when no invitation is present', async () => {
    navState.search = '';

    mockFetch([magicLinkRoute, verifyRoute]);

    await completeAuthentication('login');

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith('/dashboard');
    });
  });

  it('preserves the invitation token when switching between login and signup', () => {
    render(<AuthFlow mode="login" />);

    expect(
      screen.getByRole('link', { name: /Create an account/ }),
    ).toHaveAttribute(
      'href',
      '/signup?invite=invitation-token-123',
    );
  });

  it('preserves the invitation token when switching from signup to login', () => {
    render(<AuthFlow mode="signup" />);

    expect(
      screen.getByRole('link', { name: /Sign in/ }),
    ).toHaveAttribute(
      'href',
      '/login?invite=invitation-token-123',
    );
  });
});