import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneLoginForm } from '@/components/control-plane/ControlPlaneLoginForm';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation, router } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

// Anchored at the end: the plain string form matches by prefix, so it would
// also swallow /auth/login/mfa.
const loginOk: FetchRoute = {
  match: /^POST \/api\/control\/v1\/auth\/login$/,
  respond: () => ({
    mfa_required: true,
    challenge_token: 'challenge-token-1234567890',
  }),
};

const mfaOk: FetchRoute = {
  match: /^POST \/api\/control\/v1\/auth\/login\/mfa$/,
  respond: () => ({
    id: 'staff-1',
    email: 'ada@bagg.example',
    full_name: 'Ada Obi',
    status: 'active',
  }),
};

const bodyOf = (fetchMock: ReturnType<typeof mockFetch>, url: string) =>
  JSON.parse(String(fetchMock.calls.find((call) => call.url === url)?.init?.body));

function enterPassword(email = ' Ada@Bagg.Example ', password = 'correct horse battery staple') {
  fireEvent.change(screen.getByLabelText(/Staff email/), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
}

async function toVerifyStep() {
  render(<ControlPlaneLoginForm />);
  enterPassword();
  await screen.findByRole('heading', { name: /Verify it/ });
}

describe('ControlPlaneLoginForm: password step', () => {
  beforeEach(() => resetNavigation('/control/login'));

  it('trims and lower-cases the staff email, then asks for the authenticator code', async () => {
    const fetchMock = mockFetch([loginOk]);
    await toVerifyStep();

    expect(bodyOf(fetchMock, '/api/control/v1/auth/login')).toEqual({
      email: 'ada@bagg.example',
      password: 'correct horse battery staple',
    });
    expect(screen.getByLabelText(/Authenticator code/)).toBeInTheDocument();
  });

  it('shows the server reason and stays on the password step when credentials fail', async () => {
    mockFetch([
      {
        match: /^POST \/api\/control\/v1\/auth\/login$/,
        respond: () => json({ detail: 'Email or password is incorrect.' }, 401),
      },
    ]);

    render(<ControlPlaneLoginForm />);
    enterPassword();

    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Verify it/ })).not.toBeInTheDocument();
  });

  it('links to staff password recovery from the sign-in form', () => {
    mockFetch([]);

    render(<ControlPlaneLoginForm />);

    expect(
      screen.getByRole('link', { name: /Forgot your password\?/ }),
    ).toHaveAttribute('href', '/control/forgot-password');
  });
});

describe('ControlPlaneLoginForm: verification step', () => {
  beforeEach(() => resetNavigation('/control/login'));

  it('checks the code as soon as the sixth digit arrives, then goes where they were headed', async () => {
    navState.search = 'next=%2Fcontrol%2Fanalytics%3Ffrom%3Dsaved';
    const fetchMock = mockFetch([loginOk, mfaOk]);
    await toVerifyStep();

    fireEvent.change(screen.getByLabelText(/Authenticator code/), {
      target: { value: '123456' },
    });

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/control/analytics?from=saved'),
    );

    expect(bodyOf(fetchMock, '/api/control/v1/auth/login/mfa')).toEqual({
      challenge_token: 'challenge-token-1234567890',
      code: '123456',
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it('does not check a code that is not six digits yet', async () => {
    const fetchMock = mockFetch([loginOk, mfaOk]);
    await toVerifyStep();

    fireEvent.change(screen.getByLabelText(/Authenticator code/), {
      target: { value: '12345' },
    });

    expect(fetchMock.calls.some((call) => call.url === '/api/control/v1/auth/login/mfa')).toBe(
      false,
    );
    expect(screen.getByRole('button', { name: /Verify and sign in/ })).toBeDisabled();
  });

  it('ignores a "next" that points off-site (no open redirect)', async () => {
    navState.search = 'next=https%3A%2F%2Fevil.example%2Fphish';
    mockFetch([loginOk, mfaOk]);
    await toVerifyStep();

    fireEvent.change(screen.getByLabelText(/Authenticator code/), {
      target: { value: '123456' },
    });

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/control/analytics'));
  });

  it('shows the reason for a wrong code, clears the box and stays put', async () => {
    mockFetch([
      loginOk,
      {
        match: /^POST \/api\/control\/v1\/auth\/login\/mfa$/,
        respond: () => json({ detail: 'That code has expired.' }, 400),
      },
    ]);
    await toVerifyStep();

    fireEvent.change(screen.getByLabelText(/Authenticator code/), {
      target: { value: '000000' },
    });

    expect(await screen.findByText('That code has expired.')).toBeInTheDocument();
    expect((screen.getByLabelText(/Authenticator code/) as HTMLInputElement).value).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('sends a recovery code instead of an authenticator code', async () => {
    const fetchMock = mockFetch([loginOk, mfaOk]);
    await toVerifyStep();

    fireEvent.click(screen.getByRole('button', { name: /Use a recovery code/ }));
    fireEvent.change(screen.getByLabelText(/Recovery code/), {
      target: { value: 'abcd-efgh-ijkl' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Verify and sign in/ }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/control/analytics'));

    expect(bodyOf(fetchMock, '/api/control/v1/auth/login/mfa')).toEqual({
      challenge_token: 'challenge-token-1234567890',
      recovery_code: 'abcd-efgh-ijkl',
    });
  });

  it('can go back to the password step without losing the email', async () => {
    mockFetch([loginOk]);
    await toVerifyStep();

    fireEvent.click(screen.getByRole('button', { name: /Use a different password/ }));

    expect(screen.getByRole('heading', { name: 'Staff sign in' })).toBeInTheDocument();
    expect((screen.getByLabelText(/Staff email/) as HTMLInputElement).value).toBe(
      'ada@bagg.example',
    );
  });
});

describe('ControlPlaneLoginForm: session notices', () => {
  beforeEach(() => resetNavigation('/control/login'));

  it('explains an expired staff session on arrival', () => {
    navState.search = 'reason=expired';
    mockFetch([]);

    render(<ControlPlaneLoginForm />);

    expect(screen.getByText('Your staff session ended')).toBeInTheDocument();
  });
});
