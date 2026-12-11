'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';

import {
  Alert,
  Button,
  Dialog,
  DialogFooter,
  OtpField,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlanePostJson,
} from '@/lib/control-plane-api';

export interface ControlPlaneStepUpOptions {
  /** Server-owned step-up purpose, for example `customers.suspend`. */
  purpose: string;
  /** Human-readable action shown in the verification prompt. */
  actionLabel: string;
  /** Optional extra context about why verification is required. */
  description?: string;
}

type PendingStepUp = ControlPlaneStepUpOptions & {
  resolve: (proof: string | null) => void;
};

type StepUpChallenge = {
  challenge_token: string;
  expires_in_seconds: number;
};

type StepUpProof = {
  proof: string;
  purpose: string;
  expires_in_seconds: number;
};

/**
 * Prompt for a purpose-bound authenticator code and return the one-use proof.
 *
 * The caller must send the proof in `X-Admin-Step-Up-Proof` on the same
 * request as the protected mutation. Returning `null` means the operator
 * cancelled the prompt.
 */
export function useControlPlaneStepUp() {
  const [pending, setPending] = useState<PendingStepUp | null>(null);
  const pendingRef = useRef<PendingStepUp | null>(null);
  const [startAttempt, setStartAttempt] = useState(0);
  const [challengeToken, setChallengeToken] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const request = useCallback((options: ControlPlaneStepUpOptions) => {
    return new Promise<string | null>((resolve) => {
      const next = { ...options, resolve };
      pendingRef.current = next;
      setStarting(true);
      setPending(next);
    });
  }, []);

  const close = useCallback(() => {
    if (verifying) return;

    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(null);
  }, [verifying]);

  useEffect(() => {
    if (!pending) return;

    let cancelled = false;

    setChallengeToken('');
    setCode('');
    setError('');
    setStarting(true);

    controlPlanePostJson<StepUpChallenge>('/auth/step-up/start', {
      purpose: pending.purpose,
    })
      .then((response) => {
        if (!cancelled) {
          setChallengeToken(response.challenge_token);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof ControlPlaneApiError
              ? err.message
              : 'We could not start security verification.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setStarting(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pending, startAttempt]);

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const current = pendingRef.current;
    if (!current || !challengeToken || code.trim().length !== 6) return;
    if (verifying) return;

    setVerifying(true);
    setError('');

    try {
      const response = await controlPlanePostJson<StepUpProof>(
        '/auth/step-up/verify',
        {
          purpose: current.purpose,
          challenge_token: challengeToken,
          code: code.trim(),
        },
      );

      pendingRef.current = null;
      setPending(null);
      setCode('');
      current.resolve(response.proof);
    } catch (err) {
      setCode('');
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'That code could not be verified. Try again.',
      );
    } finally {
      setVerifying(false);
    }
  }

  const dialog = (
    <Dialog
      open={Boolean(pending)}
      onClose={close}
      title="Security verification"
      description={
        pending
          ? `Confirm that you want to ${pending.actionLabel}. Enter the six-digit code from your authenticator app.`
          : undefined
      }
    >
      <form onSubmit={verify} className="space-y-4">
        <div className="flex items-center gap-2 text-text">
          <ShieldCheck className="h-5 w-5 text-mango" aria-hidden="true" />
          <p className="text-body font-bold">Fresh verification required</p>
        </div>

        {pending?.description && (
          <p className="text-body text-text-soft">{pending.description}</p>
        )}

        {starting ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Preparing a verification challenge…
          </p>
        ) : (
          <OtpField
            id="controlPlaneStepUpCode"
            label="Authenticator code"
            hint="Open your authenticator app and enter the current six-digit code."
            autoFocus
            value={code}
            onChange={setCode}
          />
        )}

        {error && <Alert variant="error">{error}</Alert>}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={starting || verifying}
            onClick={close}
          >
            Cancel
          </Button>

          {!challengeToken && !starting ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setStartAttempt((attempt) => attempt + 1)}
            >
              Try again
            </Button>
          ) : null}

          <Button
            type="submit"
            loading={verifying}
            disabled={
              starting ||
              !challengeToken ||
              code.trim().length !== 6
            }
          >
            Verify and continue
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );

  return { request, dialog };
}
