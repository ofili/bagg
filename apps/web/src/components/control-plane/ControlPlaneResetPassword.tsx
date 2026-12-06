'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowRight, KeyRound } from 'lucide-react';

import { BagMark } from '@/components/brand';
import {
  Alert,
  Button,
  TextField,
  buttonStyles,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlanePostJson,
} from '@/lib/control-plane-api';

type Message = {
  message: string;
};

export function ControlPlaneResetPassword() {
  const [token, setToken] = useState('');
  const [ready, setReady] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    setToken(
      new URLSearchParams(window.location.search).get('token') || '',
    );
    setReady(true);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) return;

    if (password !== confirm) {
      setError('The passwords do not match.');
      return;
    }

    if (password.length < 14) {
      setError('Use at least 14 characters for your new password.');
      return;
    }

    setBusy(true);
    setError('');

    try {
      const result = await controlPlanePostJson<Message>(
        '/auth/password/reset',
        { token, password },
      );

      setDone(result.message);
      setPassword('');
      setConfirm('');
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not reset your password. Request a new link and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main
      className="flex min-h-dvh items-center justify-center bg-cream px-4 py-10 text-text"
      data-theme="light"
    >
      <section
        aria-labelledby="control-reset-heading"
        className="w-full max-w-md space-y-6 border-brut border-ink bg-surface p-6 shadow-brut sm:p-8"
      >
        <div className="flex items-center gap-2.5 border-b border-line-subtle pb-4">
          <BagMark size={36} className="shrink-0" />

          <div>
            <p className="text-label font-extrabold tracking-tight">
              Bagg Control
            </p>
            <p className="text-caption font-semibold text-text-muted">
              Staff account recovery
            </p>
          </div>
        </div>

        <div>
          <h1 id="control-reset-heading" className="text-title-l">
            Choose a new password
          </h1>

          <p className="mt-1.5 text-body text-text-soft">
            Your other staff sessions will be signed out as soon as the
            new password is saved.
          </p>
        </div>

        {!ready ? (
          <p className="text-body text-text-muted" role="status">
            Checking your reset link…
          </p>
        ) : !token ? (
          <div className="space-y-4">
            <Alert variant="error" title="This link is incomplete">
              Open the full password reset link from your staff email,
              or request a new one.
            </Alert>

            <Link
              href="/control/forgot-password"
              className={buttonStyles({
                variant: 'outline',
                fullWidth: true,
              })}
            >
              Request a new link
            </Link>
          </div>
        ) : done ? (
          <div className="space-y-4">
            <Alert variant="success" title="Password updated">
              {done}
            </Alert>

            <Link
              href="/control/login"
              className={buttonStyles({
                variant: 'outline',
                fullWidth: true,
              })}
            >
              Continue to staff sign in
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {error && <Alert variant="error">{error}</Alert>}

            <TextField
              id="staff-new-password"
              type="password"
              label="New password"
              required
              autoFocus
              autoComplete="new-password"
              minLength={14}
              maxLength={256}
              hint="Use at least 14 characters."
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />

            <TextField
              id="staff-confirm-password"
              type="password"
              label="Confirm new password"
              required
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              disabled={busy}
            />

            <Button type="submit" size="lg" fullWidth loading={busy}>
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Save new password
            </Button>
          </form>
        )}
      </section>
    </main>
  );
}
