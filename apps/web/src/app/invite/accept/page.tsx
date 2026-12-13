
'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { BagMark, Wordmark } from '@/components/brand';
import { Loader2, MailCheck, ShieldCheck } from 'lucide-react';

const API_BASE = '/api';

type AuthState = 'checking' | 'signed_out' | 'signed_in' | 'error';

type ApiError = {
  detail?: string;
  message?: string;
};

type AcceptResponse = {
  workspace_id: string;
  membership_id: string;
  role: string;
  message: string;
};

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as ApiError | null;
  return body?.detail || body?.message || `Request failed (${response.status}).`;
}

function InvitationContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const token = searchParams.get('token')?.trim() ?? '';
  const authUrl = token ? `?invite=${encodeURIComponent(token)}` : '';

  const [authState, setAuthState] = useState<AuthState>('checking');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const checkSession = useCallback(async () => {
    if (!token) {
      setAuthState('signed_out');
      return;
    }

    setAuthState('checking');
    setError(null);

    try {
      const response = await fetch(`${API_BASE}/auth/me`, {
        credentials: 'include',
        cache: 'no-store',
      });

      if (response.status === 401) {
        setAuthState('signed_out');
        return;
      }

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      setAuthState('signed_in');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'We could not verify your sign-in status. Please try again.',
      );
      setAuthState('error');
    }
  }, [token]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  async function acceptInvitation() {
    if (!token || loading || success) return;

    setLoading(true);
    setError(null);

    try {
      const response = await fetch(`${API_BASE}/team/invitations/accept`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const result = await response.json() as AcceptResponse;
      setSuccess(result.message || 'You have joined the workspace.');
      window.setTimeout(() => router.replace('/dashboard'), 900);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'We could not accept this invitation. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-cream" data-theme="light">
      <header className="mx-auto flex w-full max-w-5xl items-center px-5 py-4">
        <Link href="/" aria-label="Bagg home" className="inline-flex min-h-11 items-center gap-2">
          <BagMark size={32} />
          <Wordmark />
        </Link>
      </header>

      <main className="mx-auto flex w-full max-w-xl flex-1 items-center px-5 py-10">
        <section className="w-full border-brut border-ink bg-surface p-6 shadow-brut sm:p-8">
          <div className="flex h-12 w-12 items-center justify-center border-brut-thin border-ink bg-mango text-ink">
            <MailCheck className="h-6 w-6" aria-hidden="true" />
          </div>

          <h1 className="mt-5 text-title text-text">Join a Bagg workspace</h1>
          <p className="mt-2 text-body text-text-soft">
            Accept the invitation to join the workspace. You must sign in using
            the email address to which the invitation was sent.
          </p>

          {!token ? (
            <div role="alert" className="mt-6 border-brut-thin border-ink bg-peach p-4 text-body text-ink">
              This invitation link is incomplete. Open the full link from the invitation email.
            </div>
          ) : authState === 'checking' ? (
            <div className="flex min-h-32 items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-text-muted" aria-label="Checking sign-in" />
            </div>
          ) : authState === 'error' ? (
            <div className="mt-6 space-y-4">
              <div role="alert" className="border-brut-thin border-ink bg-peach p-4 text-body text-ink">
                <p className="font-extrabold">Could not verify your sign-in</p>
                <p className="mt-1">
                  {error || 'We could not verify your session. Please try again.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void checkSession()}
                className="flex min-h-12 w-full items-center justify-center border-brut-thin border-ink bg-mango px-4 text-body font-extrabold text-ink shadow-brut-sm"
              >
                Try again
              </button>
            </div>
          ) : authState === 'signed_out' ? (
            <div className="mt-6 space-y-4">
              <div className="flex items-start gap-3 border-brut-thin border-ink bg-surface-sunken p-4">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-text-muted" />
                <p className="text-caption text-text-soft">
                  Sign in if you already have a Bagg account, or create an account
                  with the invited email address. The invitation will be waiting
                  after verification.
                </p>
              </div>

              <Link
                href={`/login${authUrl}`}
                className="flex min-h-12 items-center justify-center border-brut-thin border-ink bg-mango px-4 text-body font-extrabold text-ink shadow-brut-sm"
              >
                Sign in to accept
              </Link>

              <Link
                href={`/signup${authUrl}`}
                className="flex min-h-12 items-center justify-center border-brut-thin border-ink bg-surface px-4 text-body font-extrabold text-text"
              >
                Create an account
              </Link>
            </div>
          ) : (
            <div className="mt-6 space-y-4">
              {error && (
                <div role="alert" className="border-brut-thin border-ink bg-peach p-4 text-body text-ink">
                  <p className="font-extrabold">Invitation not accepted</p>
                  <p className="mt-1">{error}</p>
                  <p className="mt-2 text-caption">
                    If this is the wrong Bagg account, sign in again using the
                    email address that received the invitation.
                  </p>
                  <Link
                    href={`/login${authUrl}`}
                    className="mt-3 inline-flex min-h-10 items-center font-extrabold underline"
                  >
                    Switch account
                  </Link>
                </div>
              )}

              {success ? (
                <div role="status" className="border-brut-thin border-ink bg-sun p-4 text-body text-ink">
                  <p className="font-extrabold">{success}</p>
                  <p className="mt-1 text-caption">Taking you to your workspace…</p>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void acceptInvitation()}
                    disabled={loading}
                    className="flex min-h-12 w-full items-center justify-center gap-2 border-brut-thin border-ink bg-mango px-4 text-body font-extrabold text-ink shadow-brut-sm disabled:opacity-60"
                  >
                    {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                    Accept invitation
                  </button>

                  <button
                    type="button"
                    onClick={() => void checkSession()}
                    disabled={loading}
                    className="min-h-10 w-full text-caption font-bold text-text-muted underline"
                  >
                    Check sign-in again
                  </button>
                </>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export default function AcceptInvitationPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center bg-cream">
          <Loader2 className="h-6 w-6 animate-spin text-text-muted" aria-label="Loading invitation" />
        </div>
      }
    >
      <InvitationContent />
    </Suspense>
  );
}
