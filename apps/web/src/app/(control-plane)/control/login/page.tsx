'use client';

import { useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import { BagMark } from '@/components/brand';

type LoginChallenge = {
  mfa_required: boolean;
  challenge_token: string;
};

function errorMessage(body: unknown, fallback: string) {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail?: unknown }).detail;

    if (typeof detail === 'string') {
      return detail;
    }
  }

  return fallback;
}

export default function ControlPlaneLoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nextPath =
    searchParams.get('next') || '/control/analytics';

  async function submitPassword(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const response = await fetch('/api/control/v1/auth/login', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      const body = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          errorMessage(body, 'Sign-in failed.'),
        );
      }

      const result = body as LoginChallenge;
      setChallenge(result.challenge_token);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Sign-in failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitMfa(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const payload = useRecoveryCode
        ? {
            challenge_token: challenge,
            recovery_code: recoveryCode,
          }
        : {
            challenge_token: challenge,
            code,
          };

      const response = await fetch(
        '/api/control/v1/auth/login/mfa',
        {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
      );

      const body = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          errorMessage(body, 'Verification failed.'),
        );
      }

      router.replace(
        nextPath.startsWith('/control/')
          ? nextPath
          : '/control/analytics',
      );

      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Verification failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#fff8ee] px-4 py-10 text-[#2b1405]">
      <section className="w-full max-w-md border-2 border-[#2b1405] bg-white p-6 shadow-[7px_7px_0_#2b1405] sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <BagMark size={44} />

          <div>
            <p className="text-lg font-black">Bagg Control</p>
            <p className="text-xs font-semibold text-[#6b5642]">
              Staff access only
            </p>
          </div>
        </div>

        <div className="mb-6 flex items-start gap-3">
          <ShieldCheck className="mt-1 h-5 w-5 shrink-0" />

          <div>
            <h1 className="text-2xl font-black">
              {challenge ? 'Verify it’s you' : 'Staff sign in'}
            </h1>

            <p className="mt-1 text-sm text-[#6b5642]">
              {challenge
                ? 'Enter the six-digit code from your authenticator app.'
                : 'Use your Bagg staff credentials.'}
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

        {!challenge ? (
          <form onSubmit={submitPassword} className="space-y-4">
            <label className="block space-y-1">
              <span className="text-sm font-bold">Staff email</span>

              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) =>
                  setEmail(event.target.value)
                }
                className="min-h-12 w-full border-2 border-[#2b1405] bg-white px-3 text-base"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-sm font-bold">Password</span>

              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                className="min-h-12 w-full border-2 border-[#2b1405] bg-white px-3 text-base"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="flex min-h-12 w-full items-center justify-center gap-2 border-2 border-[#2b1405] bg-[#ffc933] px-4 font-extrabold shadow-[3px_3px_0_#2b1405] disabled:opacity-60"
            >
              <LockKeyhole className="h-4 w-4" />
              {busy ? 'Signing in…' : 'Continue'}
            </button>
          </form>
        ) : (
          <form onSubmit={submitMfa} className="space-y-4">
            {useRecoveryCode ? (
              <label className="block space-y-1">
                <span className="text-sm font-bold">
                  Recovery code
                </span>

                <input
                  autoComplete="one-time-code"
                  required
                  value={recoveryCode}
                  onChange={(event) =>
                    setRecoveryCode(event.target.value)
                  }
                  className="min-h-12 w-full border-2 border-[#2b1405] bg-white px-3 font-mono text-base"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="text-sm font-bold">
                  Authenticator code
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
                  className="min-h-12 w-full border-2 border-[#2b1405] bg-white px-3 text-center font-mono text-xl tracking-[0.35em]"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className="min-h-12 w-full border-2 border-[#2b1405] bg-[#ffc933] px-4 font-extrabold shadow-[3px_3px_0_#2b1405] disabled:opacity-60"
            >
              {busy ? 'Verifying…' : 'Verify and sign in'}
            </button>

            <button
              type="button"
              onClick={() => {
                setUseRecoveryCode((value) => !value);
                setCode('');
                setRecoveryCode('');
                setError('');
              }}
              className="min-h-10 w-full text-sm font-bold underline underline-offset-4"
            >
              {useRecoveryCode
                ? 'Use authenticator code'
                : 'Use a recovery code'}
            </button>

            <button
              type="button"
              onClick={() => {
                setChallenge('');
                setPassword('');
                setCode('');
                setRecoveryCode('');
                setError('');
              }}
              className="min-h-10 w-full text-sm text-[#6b5642] underline underline-offset-4"
            >
              Back to password
            </button>
          </form>
        )}
      </section>
    </main>
  );
}