import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthFlow } from '@/components/auth/AuthFlow';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { navState, resetNavigation, router } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const sendCodeOk: FetchRoute = { match: 'POST /api/auth/magic-link', respond: () => ({ message: 'sent' }) };

const verifyOk = (onboarded: boolean): FetchRoute => ({
  match: 'POST /api/auth/verify',
  respond: () => ({ workspace: { onboarding_completed: onboarded } }),
});

const bodyOf = (fetchMock: ReturnType<typeof mockFetch>, url: string) =>
  JSON.parse(String(fetchMock.calls.find((call) => call.url === url)?.init?.body));

async function requestCode(mode: 'login' | 'signup', { email = 'Ada@Example.com ', name = '' } = {}) {
  render(<AuthFlow mode={mode} />);

  if (mode === 'signup') {
    fireEvent.change(screen.getByLabelText(/Your full name/), { target: { value: name } });
  }
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: mode === 'signup' ? /Create account/ : /Send me a code/ }));
}

const enterCode = (value: string) =>
  fireEvent.change(screen.getByLabelText(/6-digit code/), { target: { value } });

describe('AuthFlow: requesting a code', () => {
  beforeEach(() => resetNavigation('/login'));

  it('trims and lower-cases the email, then asks for the code', async () => {
    const fetchMock = mockFetch([sendCodeOk]);
    await requestCode('login');

    expect(await screen.findByRole('heading', { name: 'check your email' })).toBeInTheDocument();
    expect(bodyOf(fetchMock, '/api/auth/magic-link')).toEqual({ email: 'ada@example.com' });
    expect(screen.getByLabelText(/6-digit code/)).toBeInTheDocument();
  });

  it('does nothing for an empty email', () => {
    const fetchMock = mockFetch([sendCodeOk]);
    render(<AuthFlow mode="login" />);

    fireEvent.submit(screen.getByRole('button', { name: /Send me a code/ }).closest('form')!);

    expect(fetchMock.calls).toHaveLength(0);
  });

  it('asks for a name when signing up, without calling the server', async () => {
    const fetchMock = mockFetch([sendCodeOk]);
    await requestCode('signup', { name: '   ' });

    expect(await screen.findByText('Add your full name so we know what to call you.')).toBeInTheDocument();
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('keeps names to 120 characters', async () => {
    const fetchMock = mockFetch([sendCodeOk]);
    await requestCode('signup', { name: 'x'.repeat(121) });

    expect(await screen.findByText('Keep your name to 120 characters or fewer.')).toBeInTheDocument();
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('shows the server\'s reason and stays on the email step', async () => {
    mockFetch([{ match: 'POST /api/auth/magic-link', respond: () => json({ detail: 'Too many requests. Wait a minute.' }, 429) }]);
    await requestCode('login');

    expect(await screen.findByText('Too many requests. Wait a minute.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/6-digit code/)).not.toBeInTheDocument();
  });

  it('explains an unreadable server reply instead of failing silently', async () => {
    mockFetch([{ match: 'POST /api/auth/magic-link', respond: () => new Response('<html>502</html>', { status: 502 }) }]);
    await requestCode('login');

    expect(await screen.findByText('Unexpected response from the server. Please try again.')).toBeInTheDocument();
  });

  it('tells someone who was signed out why, but only before they have asked for a code', async () => {
    navState.search = 'expired=1';
    mockFetch([sendCodeOk]);
    await requestCode('login');

    await screen.findByLabelText(/6-digit code/);
    expect(screen.queryByText(/You were signed out/)).not.toBeInTheDocument();
  });

  it('shows the signed-out notice on arrival', () => {
    navState.search = 'expired=1';
    render(<AuthFlow mode="login" />);

    expect(screen.getByText('You were signed out. Sign in to carry on where you left off.')).toBeInTheDocument();
  });

  it('records where the visitor came from (first touch)', () => {
    window.history.replaceState({}, '', '/signup?utm_source=x&utm_campaign=nov');
    render(<AuthFlow mode="signup" />);

    expect(JSON.parse(window.sessionStorage.getItem('bagg:first-touch-attribution')!)).toMatchObject({
      source: 'x',
      campaign: 'nov',
    });
    window.history.replaceState({}, '', '/');
  });
});

describe('AuthFlow: entering the code', () => {
  beforeEach(() => resetNavigation('/login'));

  async function toCodeStep(mode: 'login' | 'signup' = 'login', routes: FetchRoute[] = [], name = 'Ada Obi') {
    const fetchMock = mockFetch([sendCodeOk, ...routes]);
    await requestCode(mode, { name });
    await screen.findByLabelText(/6-digit code/);
    return fetchMock;
  }

  it('checks the code as soon as the sixth digit arrives, then goes to the dashboard', async () => {
    const fetchMock = await toCodeStep('login', [verifyOk(true)]);

    enterCode('123456');

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'));

    const verify = fetchMock.calls.find((call) => call.url === '/api/auth/verify')!;
    expect(verify.init?.credentials).toBe('include');
    expect(bodyOf(fetchMock, '/api/auth/verify')).toMatchObject({
      email: 'ada@example.com',
      code: '123456',
      intent: 'login',
    });
    expect(bodyOf(fetchMock, '/api/auth/verify')).not.toHaveProperty('full_name');
  });

  it('does not check a code that is not six digits yet', async () => {
    const fetchMock = await toCodeStep('login', [verifyOk(true)]);

    enterCode('12345');

    expect(fetchMock.calls.some((call) => call.url === '/api/auth/verify')).toBe(false);
    expect(screen.getByRole('button', { name: 'Take me in' })).toBeDisabled();
  });

  it('sends a new account holder through setup first', async () => {
    const fetchMock = await toCodeStep('signup', [verifyOk(false)]);

    enterCode('654321');

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/onboarding'));
    expect(bodyOf(fetchMock, '/api/auth/verify')).toMatchObject({ intent: 'signup', full_name: 'Ada Obi' });
  });

  it('returns someone to the page they were heading to', async () => {
    navState.search = 'next=%2Finvoices%3Fstatus%3Dpaid';
    await toCodeStep('login', [verifyOk(true)]);

    enterCode('123456');

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/invoices?status=paid'));
  });

  it('ignores a "next" that points off-site (no open redirect)', async () => {
    navState.search = 'next=https%3A%2F%2Fevil.example%2Fphish';
    await toCodeStep('login', [verifyOk(true)]);

    enterCode('123456');

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'));
  });

  it('shows the reason for a wrong code, clears the box and does not move on', async () => {
    await toCodeStep('login', [
      { match: 'POST /api/auth/verify', respond: () => json({ detail: 'That code has expired.' }, 400) },
    ]);

    enterCode('000000');

    expect(await screen.findByText('That code has expired.')).toBeInTheDocument();
    expect((screen.getByLabelText(/6-digit code/) as HTMLInputElement).value).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/6-digit code/)).not.toBeDisabled(); // they can try again
  });

  it('falls back to a plain message when the server gives no reason', async () => {
    await toCodeStep('login', [{ match: 'POST /api/auth/verify', respond: () => json({}, 400) }]);

    enterCode('000000');

    expect(await screen.findByText("That code didn't work. Check it and try again.")).toBeInTheDocument();
  });

  it('returns a verified user to invitation acceptance with the original token', async () => {
    navState.search = 'invite=secret%2Finvitation%2Btoken';

    await toCodeStep('login', [verifyOk(true)]);

    enterCode('123456');

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/invite/accept?token=secret%2Finvitation%2Btoken',
      );
    });
  });
});

describe('AuthFlow: asking for a new code', () => {
  beforeEach(() => {
    resetNavigation('/login');
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

  // The countdown re-arms a one-second timer after every render, so move the
  // clock one second at a time, as a real person waiting would.
  const tick = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 1) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    }
  };

  it('makes people wait 30 seconds, counting down, before sending another', async () => {
    const fetchMock = mockFetch([sendCodeOk]);
    await requestCode('login');
    await flush();

    const resend = () => screen.getByRole('button', { name: /Send a new code/ });
    expect(resend()).toBeDisabled();
    expect(resend()).toHaveTextContent('Send a new code in 30s');

    await tick(10);
    expect(resend()).toHaveTextContent('Send a new code in 20s');

    await tick(20);
    expect(resend()).toBeEnabled();
    expect(resend()).toHaveTextContent('Send a new code');

    fireEvent.click(resend());
    await flush();

    expect(fetchMock.calls.filter((call) => call.url === '/api/auth/magic-link')).toHaveLength(2);
    expect(resend()).toBeDisabled(); // and the clock starts again
  });
});
