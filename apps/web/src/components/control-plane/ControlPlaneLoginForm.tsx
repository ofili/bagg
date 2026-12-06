'use client';

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  ShieldCheck,
} from 'lucide-react';

import { BagMark } from '@/components/brand';
import {
  Alert,
  Button,
  EmailField,
  OtpField,
  TextField,
  buttonStyles,
} from '@/components/ui';

type LoginChallenge = {
  mfa_required: boolean;
  challenge_token: string;
};

type Notice = {
  variant: 'info' | 'warning';
  title: string;
  body: string;
};

function readNotice(reason: string | null): Notice | null {
  switch (reason) {
    case 'expired':
      return {
        variant: 'warning',
        title: 'Your staff session ended',
        body: 'Staff sessions expire after a period away. Sign in again to pick up where you left off.',
      };
    case 'signed-out':
      return {
        variant: 'info',
        title: 'You’re signed out',
        body: 'Staff sessions end when you sign out. Sign in again when you need the control plane.',
      };
    case 'unavailable':
      return {
        variant: 'warning',
        title: 'We couldn’t check your session',
        body: 'Sign in again to continue. If this keeps happening, tell the team admin.',
      };
    default:
      return null;
  }
}

/**
 * Only ever send staff deeper into the control plane. Anything else —
 * an off-site URL, or a path that climbs back out — lands on analytics.
 */
function readDestination(next: string | null) {
  if (!next || !next.startsWith('/control/')) {
    return '/control/analytics';
  }

  try {
    const url = new URL(next, 'https://bagg.local');

    if (
      url.origin !== 'https://bagg.local' ||
      !url.pathname.startsWith('/control/')
    ) {
      return '/control/analytics';
    }

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/control/analytics';
  }
}

function readError(body: unknown, fallback: string) {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail?: unknown }).detail;

    if (typeof detail === 'string' && detail.trim()) {
      return detail;
    }

    if (Array.isArray(detail)) {
      const first = detail.find(
        (item) =>
          item &&
          typeof item === 'object' &&
          'msg' in item &&
          typeof (item as { msg?: unknown }).msg === 'string',
      );

      if (first) {
        return (first as { msg: string }).msg;
      }
    }
  }

  return fallback;
}

export function ControlPlaneLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const notice = readNotice(searchParams.get('reason'));

  const nextParam = searchParams.get('next');
  const destination = readDestination(nextParam);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const codeRef = useRef<HTMLInputElement>(null);
  const recoveryRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (challenge) {
      startedRef.current = true;
      (useRecoveryCode
        ? recoveryRef.current
        : codeRef.current
      )?.focus();
      return;
    }

    // Coming back from verification, put the caret where they need it.
    if (startedRef.current) {
      passwordRef.current?.focus();
    }
  }, [challenge, useRecoveryCode]);

  async function submitPassword(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (busy) return;

    const staffEmail = email.trim().toLowerCase();

    if (!staffEmail) return;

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
        body: JSON.stringify({
          email: staffEmail,
          password,
        }),
      });

      const body = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(
          readError(body, 'Sign-in failed. Check your details and try again.'),
        );
      }

      const result = body as LoginChallenge;

      if (!result?.challenge_token) {
        throw new Error(
          'We could not start verification. Try again in a moment.',
        );
      }

      setEmail(staffEmail);
      setPassword('');
      setChallenge(result.challenge_token);
      setCode('');
      setRecoveryCode('');
      setUseRecoveryCode(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Sign-in failed. Check your details and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(value?: string) {
    if (busy) return;

    const authenticatorCode = value ?? code;
    const recovery = recoveryCode.trim();

    if (useRecoveryCode) {
      if (recovery.length < 12) return;
    } else if (authenticatorCode.length !== 6) {
      return;
    }

    setBusy(true);
    setError('');

    try {
      const payload = useRecoveryCode
        ? {
            challenge_token: challenge,
            recovery_code: recovery,
          }
        : {
            challenge_token: challenge,
            code: authenticatorCode,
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

      const body = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(
          readError(
            body,
            'Verification failed. Check the code and try again.',
          ),
        );
      }

      router.replace(destination);
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Verification failed. Check the code and try again.',
      );

      if (!useRecoveryCode) {
        setCode('');
        codeRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void verifyCode();
  }

  function handleCodeChange(next: string) {
    setCode(next);

    if (next.length === 6) {
      void verifyCode(next);
    }
  }

  function toggleRecoveryCode() {
    setUseRecoveryCode((value) => !value);
    setCode('');
    setRecoveryCode('');
    setError('');
  }

  function backToPassword() {
    setChallenge('');
    setPassword('');
    setCode('');
    setRecoveryCode('');
    setUseRecoveryCode(false);
    setError('');
  }

  const canVerify = useRecoveryCode
    ? recoveryCode.trim().length >= 12
    : code.length === 6;

  return (
    <main
      className="flex min-h-dvh items-center justify-center bg-cream px-4 py-10 text-text"
      data-theme="light"
    >
      <section
        aria-labelledby="control-signin-heading"
        className="w-full max-w-md space-y-6 border-brut border-ink bg-surface p-6 shadow-brut sm:p-8"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line-subtle pb-4">
          <div className="flex items-center gap-2.5">
            <BagMark size={36} className="shrink-0" />

            <span className="text-label font-extrabold tracking-tight text-text">
              Bagg Control
            </span>
          </div>

          <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-text-muted">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Internal
          </span>
        </div>

        <div>
          <h1
            id="control-signin-heading"
            className="text-title-l text-text"
          >
            {challenge ? 'Verify it’s you' : 'Staff sign in'}
          </h1>

          {challenge && (
            <p className="mt-1.5 text-body text-text-soft">
              {useRecoveryCode
                ? 'Enter a one-time recovery code.'
                : 'Enter the 6-digit code from your authenticator app.'}
            </p>
          )}
        </div>

        {!error && notice && (
          <Alert variant={notice.variant} title={notice.title}>
            {notice.body}
          </Alert>
        )}

        {error && <Alert variant="error">{error}</Alert>}

        {!challenge ? (
          <form onSubmit={submitPassword} className="space-y-4">
            <EmailField
              id="staff-email"
              label="Staff email"
              required
              autoFocus
              autoComplete="email"
              autoCapitalize="none"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />

            <TextField
              ref={passwordRef}
              id="staff-password"
              type="password"
              label="Password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />

            <Button
              type="submit"
              size="lg"
              fullWidth
              loading={busy}
            >
              Continue
              <ArrowRight
                className="h-4 w-4"
                aria-hidden="true"
              />
            </Button>

            <p className="text-center text-body">
              <Link
                href="/control/forgot-password"
                className={buttonStyles({ variant: 'link' })}
              >
                Forgot your password?
              </Link>
            </p>
          </form>
        ) : (
          <form onSubmit={submitCode} className="space-y-4">
            {useRecoveryCode ? (
              <TextField
                ref={recoveryRef}
                id="staff-recovery-code"
                label="Recovery code"
                required
                autoComplete="one-time-code"
                spellCheck={false}
                maxLength={40}
                className="font-mono"
                value={recoveryCode}
                onChange={(event) =>
                  setRecoveryCode(event.target.value)
                }
                disabled={busy}
              />
            ) : (
              <OtpField
                ref={codeRef}
                id="staff-authenticator-code"
                label="Authenticator code"
                placeholder="000000"
                value={code}
                onChange={handleCodeChange}
                disabled={busy}
              />
            )}

            <Button
              type="submit"
              size="lg"
              fullWidth
              loading={busy}
              disabled={!canVerify}
            >
              Verify and sign in
              <ArrowRight
                className="h-4 w-4"
                aria-hidden="true"
              />
            </Button>

            <div className="flex flex-col items-center gap-1 pt-1">
              <button
                type="button"
                onClick={toggleRecoveryCode}
                disabled={busy}
                className={buttonStyles({ variant: 'link' })}
              >
                {useRecoveryCode
                  ? 'Use an authenticator code'
                  : 'Use a recovery code'}
              </button>

              <button
                type="button"
                onClick={backToPassword}
                disabled={busy}
                className={buttonStyles({ variant: 'link' })}
              >
                <ArrowLeft
                  className="h-3.5 w-3.5"
                  aria-hidden="true"
                />
                Use a different password
              </button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
