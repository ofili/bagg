'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, KeyRound } from 'lucide-react';

import { BagMark } from '@/components/brand';
import { Alert, Button, EmailField, buttonStyles } from '@/components/ui';
import { ControlPlaneApiError, controlPlanePostJson } from '@/lib/control-plane-api';

type Message = {
  message: string;
};

export function ControlPlaneForgotPassword() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) return;

    setBusy(true);
    setError('');

    try {
      const result = await controlPlanePostJson<Message>(
        '/auth/password/forgot',
        { email: email.trim().toLowerCase() },
      );

      setSent(result.message);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not start password recovery. Try again in a moment.',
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
        aria-labelledby="control-forgot-heading"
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
          <h1 id="control-forgot-heading" className="text-title-l">
            Reset your staff password
          </h1>

          <p className="mt-1.5 text-body text-text-soft">
            Enter the email address on your staff account. If it is
            active, we will send a one-time reset link that expires in
            30 minutes.
          </p>
        </div>

        {error && <Alert variant="error">{error}</Alert>}

        {sent ? (
          <div className="space-y-4">
            <Alert variant="success" title="Check your inbox">
              {sent}
            </Alert>

            <p className="text-body text-text-soft">
              The link can be used once. If it has expired, request a
              new one from this page.
            </p>

            <Link
              href="/control/login"
              className={buttonStyles({ variant: 'outline', fullWidth: true })}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to staff sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <EmailField
              id="staff-recovery-email"
              label="Staff email"
              required
              autoFocus
              autoComplete="email"
              autoCapitalize="none"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />

            <Button type="submit" size="lg" fullWidth loading={busy}>
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Send reset link
            </Button>

            <p className="text-center text-body">
              <Link
                href="/control/login"
                className={buttonStyles({ variant: 'link' })}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Back to staff sign in
              </Link>
            </p>
          </form>
        )}
      </section>
    </main>
  );
}
