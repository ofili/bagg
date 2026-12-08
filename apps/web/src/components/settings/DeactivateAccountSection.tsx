'use client';

/*
 * Deactivating an account is irreversible, so the whole flow lives here:
 * the danger-zone panel, the phrase confirmation, and the step-up challenge
 * that must be verified before the account is removed.
 *
 * The endpoint is `delete_account`, which deactivates and anonymises the
 * profile rather than erasing financial records; the copy says so, because
 * "delete" would promise more than happens.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ShieldCheck } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Alert, Dialog, OtpField, TextField } from '@/components/ui';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { readError } from '@/lib/query';

const API_BASE = '/api';

interface PendingAccountDeletion {
  challengeId: string;
  confirmationPhrase: string;
}

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

export function DeactivateAccountSection() {
  const router = useRouter();

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [showStepUpModal, setShowStepUpModal] = useState(false);
  const [stepUpCode, setStepUpCode] = useState('');
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [verifyingStepUp, setVerifyingStepUp] = useState(false);
  const [pendingDeletion, setPendingDeletion] =
    useState<PendingAccountDeletion | null>(null);

  const handleDeleteAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (deletePhrase !== 'DELETE MY ACCOUNT') {
      setDeleteError('Type DELETE MY ACCOUNT exactly to confirm.');
      return;
    }

    try {
      setDeletingAccount(true);
      setDeleteError(null);

      const payload = {
        action: 'delete_account',
        confirmation_phrase: 'DELETE MY ACCOUNT',
      };

      const response = await fetch(`${API_BASE}/security/step-up/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          purpose: 'account_deletion',
          resource_type: 'account',
          resource_id: null,
          payload,
        }),
      });

      if (!response.ok) {
        throw await readError(
          response,
          'Could not initiate security verification.',
        );
      }

      const data = await response.json();

      setPendingDeletion({
        challengeId: data.challenge_id,
        confirmationPhrase: payload.confirmation_phrase,
      });

      setStepUpCode(data.code || '');
      setStepUpError(null);
      setShowDeleteModal(false);
      setShowStepUpModal(true);
    } catch (err) {
      setDeleteError(errorText(err, 'We could not initiate account deletion.'));
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleVerifyDeletion = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();

    if (
      !pendingDeletion ||
      stepUpCode.trim().length !== 6 ||
      verifyingStepUp
    ) {
      return;
    }

    try {
      setVerifyingStepUp(true);
      setStepUpError(null);

      const challenge = pendingDeletion;

      const verifyResponse = await fetch(
        `${API_BASE}/security/step-up/verify`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            challenge_id: challenge.challengeId,
            code: stepUpCode.trim(),
          }),
        },
      );

      if (!verifyResponse.ok) {
        throw await readError(
          verifyResponse,
          'Invalid or expired verification code. Try again.',
        );
      }

      // Verification has succeeded. Do not reuse this challenge ID
      // if the subsequent deactivation request fails.
      setPendingDeletion(null);
      setStepUpCode('');

      const deleteResponse = await fetch(
        `${API_BASE}/compliance/delete-account`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            challenge_id: challenge.challengeId,
            confirmation_phrase: challenge.confirmationPhrase,
          }),
        },
      );

      if (!deleteResponse.ok) {
        const message = errorText(
          await readError(
            deleteResponse,
            'Your account could not be deactivated.',
          ),
          'Your account could not be deactivated.',
        );

        setShowStepUpModal(false);
        setShowDeleteModal(true);
        setDeleteError(
          `${message} Please submit again to initiate a new security verification.`,
        );

        return;
      }

      setShowStepUpModal(false);
      router.replace('/login');
    } catch (err) {
      setStepUpError(errorText(err, 'Verification failed. Try again.'));
    } finally {
      setVerifyingStepUp(false);
    }
  };

  return (
    <>
      <section
        id="danger"
        className="scroll-mt-24 border-brut border-danger bg-surface p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-status-late text-status-late-fg">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>

          <div className="min-w-0 flex-1">
            <h2 className="text-heading text-text">Deactivate your account</h2>
            <p className="mt-1 max-w-xl text-body text-text-soft">
              Deactivating your account revokes active sessions and sign-in
              credentials and anonymises your account profile. Financial documents,
              payment records and relevant audit history are retained.
            </p>

            <Button
              type="button"
              variant="danger"
              onClick={() => {
                setDeleteError(null);
                setDeletePhrase('');
                setShowDeleteModal(true);
              }}
              className="mt-4"
            >
              Deactivate account
            </Button>
          </div>
        </div>
      </section>

      <Sheet
        open={showDeleteModal}
        onOpenChange={(open) => {
          if (deletingAccount) return;
          setShowDeleteModal(open);
        }}
      >
        <SheetContent className="max-h-[92dvh] overflow-y-auto rounded-t-sheet border-brut border-ink bg-surface p-5 pb-0 sm:inset-0 sm:m-auto sm:h-fit sm:w-[calc(100vw-2rem)] sm:max-w-md sm:rounded-sheet">
          <div className="mb-4 flex items-start gap-3">
            <AlertTriangle className="mt-1 h-5 w-5 shrink-0 text-status-late-fg" />
            <div>
              <h2 className="text-title text-text">Deactivate your account?</h2>
              <p className="mt-1 text-body text-text-soft">
                Your account will be deactivated and your profile anonymised.
                Financial documents and payment records will be retained.
                You will no longer be able to sign in to this account.
              </p>
            </div>
          </div>

          <form onSubmit={handleDeleteAccount} className="space-y-4">
            <TextField
              label="Confirmation phrase"
              hint="Type DELETE MY ACCOUNT exactly to continue."
              required
              placeholder="DELETE MY ACCOUNT"
              value={deletePhrase}
              onChange={(event) => setDeletePhrase(event.target.value)}
              className="font-mono font-bold"
            />

            {deleteError && <Alert variant="error">{deleteError}</Alert>}

            <SheetFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowDeleteModal(false)}
              >
                Keep my account
              </Button>

              <Button
                type="submit"
                variant="danger"
                loading={deletingAccount}
                disabled={deletePhrase !== 'DELETE MY ACCOUNT'}
              >
                Continue
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>

      <Dialog
        open={showStepUpModal}
        onClose={() => {
          if (verifyingStepUp) return;
          setShowStepUpModal(false);
          setPendingDeletion(null);
          setStepUpCode('');
          setStepUpError(null);
        }}
        title="Security verification"
        description="To protect your account, Bagg requires you to verify this request before deactivation. Enter the six-digit code sent to your account email. The code expires after five minutes."
      >
        <form onSubmit={handleVerifyDeletion} className="space-y-4">
          <div className="flex items-center gap-2 text-text">
            <ShieldCheck className="h-5 w-5 text-mango" />
            <p className="text-body font-bold">Confirm account deletion</p>
          </div>

          <OtpField
            id="accountDeletionCode"
            label="Verification code"
            length={6}
            placeholder="123456"
            value={stepUpCode}
            onChange={setStepUpCode}
          />

          {stepUpError && <Alert variant="error">{stepUpError}</Alert>}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={verifyingStepUp}
              onClick={() => {
                setShowStepUpModal(false);
                setPendingDeletion(null);
                setStepUpCode('');
                setStepUpError(null);
              }}
            >
              Cancel
            </Button>

            <Button
              type="submit"
              variant="danger"
              loading={verifyingStepUp}
              disabled={stepUpCode.trim().length !== 6 || !pendingDeletion}
            >
              Confirm deletion
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
