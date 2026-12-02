'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { KeyRound, ShieldCheck } from 'lucide-react';

type ActivationStart = {
  activation_token: string;
  otpauth_uri: string;
  email: string;
  recovery_codes: string[];
};

function apiError(body: unknown, fallback: string) {
  if (body && typeof body === 'object' && 'detail' in body) {
    const {detail} = body as { detail?: unknown };

    if (typeof detail === 'string') {
      return detail;
    }
  }

  return fallback;
}

export default function ControlPlaneActivationPage() {
  const router = useRouter();
  const [invitationToken, setInvitationToken] = useState('');
    const [queryReady, setQueryReady] = useState(false);

    useEffect(() => {
    const token = new URLSearchParams(
        window.location.search,
    ).get('token') || '';

    setInvitationToken(token);
    setQueryReady(true);
    }, []);

  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [activation, setActivation] =
    useState<ActivationStart | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [activated, setActivated] = useState(false);

  const authenticatorSecret = useMemo(() => {
    if (!activation?.otpauth_uri) {
      return '';
    }

    try {
      return (
        new URL(activation.otpauth_uri).searchParams.get(
          'secret',
        ) || ''
      );
    } catch {
      return '';
    }
  }, [activation]);

  async function acceptInvitation(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setError('');

    if (password !== passwordConfirm) {
      setError('The passwords do not match.');
      return;
    }

    setBusy(true);

    try {
      const response = await fetch(
        '/api/control/v1/auth/invitation/accept',
        {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            token: invitationToken,
            password,
          }),
        },
      );

      const body = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          apiError(body, 'Invitation could not be accepted.'),
        );
      }

      setActivation(body as ActivationStart);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Invitation could not be accepted.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmActivation(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const response = await fetch(
        '/api/control/v1/auth/activation/confirm',
        {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            activation_token: activation?.activation_token,
            code,
          }),
        },
      );

      const body = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          apiError(
            body,
            'Authenticator verification failed.',
          ),
        );
      }

      setActivated(true);
      router.replace('/control/analytics');
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Authenticator verification failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (!queryReady) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#fff8ee] px-4 py-10 text-[#2b1405]">
      <p className="text-sm font-semibold">
        Checking invitation…
      </p>
    </main>
  );
}

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#fff8ee] px-4 py-10 text-[#2b1405]">
      <section className="w-full max-w-xl border-2 border-[#2b1405] bg-white p-6 shadow-[7px_7px_0_#2b1405] sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center border-2 border-[#2b1405] bg-[#ff4f8b] text-xl font-black">
            B
          </span>

          <div>
            <p className="text-lg font-black">Bagg Control</p>
            <p className="text-xs font-semibold text-[#6b5642]">
              Staff account activation
            </p>
          </div>
        </div>

        <div className="mb-6 flex items-start gap-3">
          <ShieldCheck className="mt-1 h-5 w-5 shrink-0" />

          <div>
            <h1 className="text-2xl font-black">
              Activate staff access
            </h1>

            <p className="mt-1 text-sm text-[#6b5642]">
              Set your password, enrol an authenticator, and
              retain your recovery codes.
            </p>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="mb-4 border-2 border-[#b3261e] bg-[#fce0de] p-3 text-sm font-semibold text-[#8a1c14]"
          >
            {error}
          </p>
        )}

        {!invitationToken ? (
          <p className="border-2 border-[#b3261e] bg-[#fce0de] p-4 text-sm font-semibold text-[#8a1c14]">
            This activation link is incomplete. Open the full
            invitation link sent to your staff email.
          </p>
        ) : !activation ? (
          <form
            onSubmit={acceptInvitation}
            className="space-y-4"
          >
            <label className="block space-y-1">
              <span className="text-sm font-bold">
                New password
              </span>

              <input
                type="password"
                autoComplete="new-password"
                minLength={14}
                maxLength={256}
                required
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                className="min-h-12 w-full border-2 border-[#2b1405] px-3 text-base"
              />

              <span className="text-xs text-[#6b5642]">
                Use at least 14 characters.
              </span>
            </label>

            <label className="block space-y-1">
              <span className="text-sm font-bold">
                Confirm password
              </span>

              <input
                type="password"
                autoComplete="new-password"
                required
                value={passwordConfirm}
                onChange={(event) =>
                  setPasswordConfirm(event.target.value)
                }
                className="min-h-12 w-full border-2 border-[#2b1405] px-3 text-base"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="min-h-12 w-full border-2 border-[#2b1405] bg-[#ffc933] px-4 font-extrabold shadow-[3px_3px_0_#2b1405] disabled:opacity-60"
            >
              {busy
                ? 'Preparing activation…'
                : 'Set password and continue'}
            </button>
          </form>
        ) : (
          <div className="space-y-5">
            <div className="border-2 border-[#2b1405] bg-[#fff8ee] p-4">
              <h2 className="font-extrabold">
                1. Enrol your authenticator
              </h2>

              <p className="mt-1 text-sm text-[#6b5642]">
                Add this account in your authenticator app using
                the setup key below. The app must support
                time-based one-time passwords (TOTP).
              </p>

              <p className="mt-3 text-xs font-bold uppercase tracking-wide">
                Account
              </p>

              <p className="break-all text-sm">
                {activation.email}
              </p>

              <p className="mt-3 text-xs font-bold uppercase tracking-wide">
                Manual setup key
              </p>

              <p className="mt-1 break-all border border-[#2b1405] bg-white p-3 font-mono text-sm">
                {authenticatorSecret ||
                  'Use the authenticator URI below.'}
              </p>

              <details className="mt-3">
                <summary className="cursor-pointer text-sm font-bold underline">
                  Show authenticator URI
                </summary>

                <p className="mt-2 break-all text-xs text-[#6b5642]">
                  {activation.otpauth_uri}
                </p>
              </details>
            </div>

            <div className="border-2 border-[#b84900] bg-[#fff0c2] p-4">
              <h2 className="font-extrabold">
                2. Save your recovery codes
              </h2>

              <p className="mt-1 text-sm">
                Each code can be used once if you lose access to
                your authenticator. Store these somewhere secure.
                They will not be shown again.
              </p>

              <div className="mt-3 grid grid-cols-2 gap-2">
                {activation.recovery_codes.map(
                  (recoveryCode) => (
                    <code
                      key={recoveryCode}
                      className="border border-[#2b1405] bg-white p-2 text-center text-sm font-bold"
                    >
                      {recoveryCode}
                    </code>
                  ),
                )}
              </div>
            </div>

            <form
              onSubmit={confirmActivation}
              className="space-y-3"
            >
              <h2 className="font-extrabold">
                3. Verify and activate
              </h2>

              <label className="block space-y-1">
                <span className="text-sm font-bold">
                  Six-digit authenticator code
                </span>

                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  minLength={6}
                  maxLength={6}
                  required
                  value={code}
                  onChange={(event) =>
                    setCode(
                      event.target.value
                        .replace(/\D/g, '')
                        .slice(0, 6),
                    )
                  }
                  className="min-h-12 w-full border-2 border-[#2b1405] px-3 text-center font-mono text-xl tracking-[0.35em]"
                />
              </label>

              <button
                type="submit"
                disabled={busy || activated}
                className="flex min-h-12 w-full items-center justify-center gap-2 border-2 border-[#2b1405] bg-[#ffc933] px-4 font-extrabold shadow-[3px_3px_0_#2b1405] disabled:opacity-60"
              >
                <KeyRound className="h-4 w-4" />
                {busy
                  ? 'Verifying…'
                  : 'Activate staff account'}
              </button>
            </form>
          </div>
        )}
      </section>
    </main>
  );
}