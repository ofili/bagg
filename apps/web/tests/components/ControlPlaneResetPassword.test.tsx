import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneResetPassword } from '@/components/control-plane/ControlPlaneResetPassword';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

function visit(search: string) {
  window.history.replaceState({}, '', `/control/reset-password${search}`);
}

function fillPasswords(password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText(/^New password/), {
    target: { value: password },
  });
  fireEvent.change(screen.getByLabelText(/^Confirm new password/), {
    target: { value: confirm },
  });
}

describe('ControlPlaneResetPassword', () => {
  afterEach(() => {
    resetNavigation('/control/login');
    visit('');
  });

  it('rejects an incomplete reset link without contacting the API', () => {
    visit('');
    const fetchMock = mockFetch([]);

    render(<ControlPlaneResetPassword />);

    expect(
      screen.getByText('This link is incomplete'),
    ).toBeInTheDocument();
    expect(screen.getByText('Request a new link')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates the confirmation before submitting', async () => {
    visit('?token=reset-token-123');
    const fetchMock = mockFetch([]);

    render(<ControlPlaneResetPassword />);

    await screen.findByLabelText(/^New password/);
    fillPasswords('a very strong new password', 'a different password');
    fireEvent.click(screen.getByRole('button', { name: /Save new password/ }));

    expect(
      screen.getByText('The passwords do not match.'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the one-time token and shows the success state', async () => {
    visit('?token=reset-token-123');
    const fetchMock = mockFetch([
      {
        match: 'POST /api/control/v1/auth/password/reset',
        respond: () => ({
          message:
            'Your staff password has been updated. Sign in with the new password.',
        }),
      },
    ]);

    render(<ControlPlaneResetPassword />);

    await screen.findByLabelText(/^New password/);
    fillPasswords('a very strong new password');
    fireEvent.click(screen.getByRole('button', { name: /Save new password/ }));

    expect(
      await screen.findByText('Password updated'),
    ).toBeInTheDocument();

    const body = JSON.parse(
      String(
        fetchMock.calls.find(
          (call) => call.url === '/api/control/v1/auth/password/reset',
        )?.init?.body,
      ),
    );

    expect(body).toEqual({
      token: 'reset-token-123',
      password: 'a very strong new password',
    });
    expect(
      screen.getByText('Continue to staff sign in'),
    ).toBeInTheDocument();
  });

  it('shows the server reason when the token has expired', async () => {
    visit('?token=expired-token');
    mockFetch([
      {
        match: 'POST /api/control/v1/auth/password/reset',
        respond: () =>
          json(
            { detail: 'This reset link has expired. Request a new one.' },
            400,
          ),
      },
    ]);

    render(<ControlPlaneResetPassword />);

    await screen.findByLabelText(/^New password/);
    fillPasswords('a very strong new password');
    fireEvent.click(screen.getByRole('button', { name: /Save new password/ }));

    expect(
      await screen.findByText(
        'This reset link has expired. Request a new one.',
      ),
    ).toBeInTheDocument();
  });
});
