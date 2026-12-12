'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  KeyRound,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';

import {
  Alert,
  Button,
  Card,
  Checkbox,
  OtpField,
  PageContainer,
  PageHeader,
  TextField,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlaneDeleteJson,
  controlPlaneGetJson,
  controlPlanePostJson,
} from '@/lib/control-plane-api';

type Message = {
  message: string;
};

type Session = {
  id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string | null;
  ip_address: string | null;
  user_agent: string | null;
  current: boolean;
};

type SessionList = {
  sessions: Session[];
};

type MfaStart = {
  activation_token: string;
  otpauth_uri: string;
  recovery_codes: string[];
};

type RecoveryCodes = {
  recovery_codes: string[];
};

function readError(error: unknown, fallback: string) {
  return error instanceof ControlPlaneApiError
    ? error.message
    : fallback;
}

function formatTimestamp(value: string | null) {
  if (!value) return 'Never';

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return parsed.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function RecoveryCodeGrid({ codes }: { codes: string[] }) {
  return (
    <ul className="mt-3 grid grid-cols-2 gap-2">
      {codes.map((code) => (
        <li key={code}>
          <code className="block border-brut-thin border-ink bg-surface p-2 text-center text-body font-bold">
            {code}
          </code>
        </li>
      ))}
    </ul>
  );
}

export function ControlPlaneAccountSecurity({
  embedded = false,
}: {
  embedded?: boolean;
} = {}) {
  const router = useRouter();

  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState('');
  const [sessionsNotice, setSessionsNotice] = useState('');
  const [sessionActionId, setSessionActionId] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordCode, setPasswordCode] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordNotice, setPasswordNotice] = useState('');

  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaRecoveryCode, setMfaRecoveryCode] = useState('');
  const [mfaUseRecovery, setMfaUseRecovery] = useState(false);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState('');
  const [mfaNotice, setMfaNotice] = useState('');
  const [mfaSetup, setMfaSetup] = useState<MfaStart | null>(null);
  const [mfaConfirmCode, setMfaConfirmCode] = useState('');
  const [mfaConfirmBusy, setMfaConfirmBusy] = useState(false);
  const [mfaConfirmError, setMfaConfirmError] = useState('');

  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[]>(
    [],
  );

  const mfaSecret = useMemo(() => {
    if (!mfaSetup?.otpauth_uri) return '';

    try {
      return (
        new URL(mfaSetup.otpauth_uri).searchParams.get('secret') || ''
      );
    } catch {
      return '';
    }
  }, [mfaSetup]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError('');

    try {
      const result = await controlPlaneGetJson<SessionList>(
        '/auth/sessions',
      );

      setSessions(result.sessions);
    } catch (error) {
      setSessionsError(
        readError(error, 'We could not load your staff sessions.'),
      );
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (passwordBusy) return;

    if (newPassword !== confirmPassword) {
      setPasswordError('The new passwords do not match.');
      return;
    }

    if (newPassword.length < 14) {
      setPasswordError('Use at least 14 characters for the new password.');
      return;
    }

    setPasswordBusy(true);
    setPasswordError('');
    setPasswordNotice('');

    try {
      const result = await controlPlanePostJson<Message>(
        '/auth/password/change',
        {
          current_password: currentPassword,
          new_password: newPassword,
          code: passwordCode,
        },
      );

      setPasswordNotice(result.message);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordCode('');
      await loadSessions();
    } catch (error) {
      setPasswordError(
        readError(error, 'We could not change your password.'),
      );
    } finally {
      setPasswordBusy(false);
    }
  }

  async function startMfaReenrollment(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (mfaBusy) return;

    if (!mfaUseRecovery && mfaCode.length !== 6) {
      setMfaError('Enter the 6-digit code from your current authenticator.');
      return;
    }

    if (mfaUseRecovery && mfaRecoveryCode.trim().length < 12) {
      setMfaError('Enter one of your current recovery codes.');
      return;
    }

    setMfaBusy(true);
    setMfaError('');
    setMfaNotice('');

    try {
      const result = await controlPlanePostJson<MfaStart>(
        '/auth/mfa/reenroll',
        mfaUseRecovery
          ? {
              password: mfaPassword,
              recovery_code: mfaRecoveryCode.trim(),
            }
          : {
              password: mfaPassword,
              code: mfaCode,
            },
      );

      setMfaSetup(result);
      setMfaPassword('');
      setMfaCode('');
      setMfaRecoveryCode('');
      setMfaConfirmCode('');
    } catch (error) {
      setMfaError(
        readError(error, 'We could not start authenticator setup.'),
      );
    } finally {
      setMfaBusy(false);
    }
  }

  async function confirmMfaReenrollment(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (mfaConfirmBusy || !mfaSetup) return;

    setMfaConfirmBusy(true);
    setMfaConfirmError('');

    try {
      const result = await controlPlanePostJson<Message>(
        '/auth/mfa/reenroll/confirm',
        {
          activation_token: mfaSetup.activation_token,
          code: mfaConfirmCode,
        },
      );

      setMfaNotice(result.message);
      setMfaSetup(null);
      await loadSessions();
    } catch (error) {
      setMfaConfirmError(
        readError(error, 'We could not verify the new authenticator.'),
      );
    } finally {
      setMfaConfirmBusy(false);
    }
  }

  async function regenerateRecoveryCodes(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (recoveryBusy || recoveryCode.length !== 6) return;

    setRecoveryBusy(true);
    setRecoveryError('');
    setRecoveryNotice('');

    try {
      const result = await controlPlanePostJson<RecoveryCodes>(
        '/auth/recovery-codes/regenerate',
        { code: recoveryCode },
      );

      setNewRecoveryCodes(result.recovery_codes);
      setRecoveryCode('');
      setRecoveryNotice(
        'New recovery codes created. The previous codes no longer work.',
      );
    } catch (error) {
      setRecoveryError(
        readError(error, 'We could not create new recovery codes.'),
      );
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function revokeSession(session: Session) {
    if (sessionActionId) return;

    const confirmed = window.confirm(
      session.current
        ? 'Sign out your current staff session?'
        : 'Sign out this staff session?',
    );

    if (!confirmed) return;

    setSessionActionId(session.id);
    setSessionsError('');
    setSessionsNotice('');

    try {
      const result = await controlPlaneDeleteJson<Message>(
        `/auth/sessions/${session.id}`,
      );

      if (session.current) {
        router.replace('/control/login?reason=signed-out');
        router.refresh();
        return;
      }

      setSessionsNotice(result.message);
      await loadSessions();
    } catch (error) {
      setSessionsError(
        readError(error, 'We could not sign out that session.'),
      );
    } finally {
      setSessionActionId('');
    }
  }

  async function revokeOtherSessions() {
    if (sessionActionId) return;

    if (
      !window.confirm(
        'Sign out every other staff session for your account?',
      )
    ) {
      return;
    }

    setSessionActionId('others');
    setSessionsError('');
    setSessionsNotice('');

    try {
      const result = await controlPlanePostJson<Message>(
        '/auth/sessions/revoke-others',
      );
      setSessionsNotice(result.message);
      await loadSessions();
    } catch (error) {
      setSessionsError(
        readError(error, 'We could not sign out your other sessions.'),
      );
    } finally {
      setSessionActionId('');
    }
  }

  const content = (
    <>
      {!embedded && (
        <PageHeader
          eyebrow="Staff security"
          title="Your staff security"
          description="Manage the password, authenticator, recovery codes, and active sessions attached to your Bagg Control account."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadSessions()}
              disabled={sessionsLoading}
            >
              <RefreshCw
                className="h-4 w-4"
                aria-hidden="true"
              />
              Refresh sessions
            </Button>
          }
        />
      )}

      <Card zone="calm" className="space-y-4">
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-5 w-5" aria-hidden="true" />

          <div>
            <h2 className="text-title-s font-extrabold">
              Change password
            </h2>
            <p className="text-body text-text-soft">
              Confirm your current password and an authenticator code.
              Other sessions are signed out when the password changes.
            </p>
          </div>
        </div>

        {passwordError && <Alert variant="error">{passwordError}</Alert>}
        {passwordNotice && (
          <Alert variant="success">{passwordNotice}</Alert>
        )}

        <form onSubmit={changePassword} className="space-y-4">
          <TextField
            id="current-staff-password"
            type="password"
            label="Current password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            disabled={passwordBusy}
          />

          <TextField
            id="new-staff-password"
            type="password"
            label="New password"
            required
            autoComplete="new-password"
            minLength={14}
            maxLength={256}
            hint="Use at least 14 characters."
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            disabled={passwordBusy}
          />

          <TextField
            id="confirm-staff-password"
            type="password"
            label="Confirm new password"
            required
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            disabled={passwordBusy}
          />

          <OtpField
            id="password-change-code"
            label="Authenticator code"
            placeholder="000000"
            value={passwordCode}
            onChange={setPasswordCode}
            disabled={passwordBusy}
          />

          <Button type="submit" loading={passwordBusy}>
            Save new password
          </Button>
        </form>
      </Card>

      <Card zone="calm" className="space-y-4">
        <div className="flex items-start gap-3">
          <Smartphone className="mt-0.5 h-5 w-5" aria-hidden="true" />

          <div>
            <h2 className="text-title-s font-extrabold">
              Replace your authenticator
            </h2>
            <p className="text-body text-text-soft">
              Use this when you have a new phone or your authenticator
              was lost. Your current recovery codes stop working.
            </p>
          </div>
        </div>

        {mfaError && <Alert variant="error">{mfaError}</Alert>}
        {mfaNotice && <Alert variant="success">{mfaNotice}</Alert>}

        {mfaSetup ? (
          <div className="space-y-4">
            <Alert variant="warning" title="Save these recovery codes">
              They replace your previous codes and will not be shown
              again.
            </Alert>

            <RecoveryCodeGrid codes={mfaSetup.recovery_codes} />

            <div className="border-brut-thin border-ink bg-surface-tint p-4">
              <p className="text-caption font-extrabold uppercase tracking-wide text-text-muted">
                Manual setup key
              </p>
              <p className="mt-1 break-all font-mono text-body">
                {mfaSecret || 'Use the authenticator URI below.'}
              </p>

              <details className="mt-3">
                <summary className="cursor-pointer text-body font-bold underline">
                  Show authenticator URI
                </summary>
                <p className="mt-2 break-all text-caption text-text-soft">
                  {mfaSetup.otpauth_uri}
                </p>
              </details>
            </div>

            <form
              onSubmit={confirmMfaReenrollment}
              className="space-y-3"
            >
              {mfaConfirmError && (
                <Alert variant="error">{mfaConfirmError}</Alert>
              )}

              <OtpField
                id="new-authenticator-code"
                label="Code from the new authenticator"
                placeholder="000000"
                value={mfaConfirmCode}
                onChange={setMfaConfirmCode}
                disabled={mfaConfirmBusy}
              />

              <Button
                type="submit"
                loading={mfaConfirmBusy}
                disabled={mfaConfirmCode.length !== 6}
              >
                <ShieldCheck
                  className="h-4 w-4"
                  aria-hidden="true"
                />
                Confirm new authenticator
              </Button>
            </form>
          </div>
        ) : (
          <form
            onSubmit={startMfaReenrollment}
            className="space-y-4"
          >
            <TextField
              id="mfa-staff-password"
              type="password"
              label="Current password"
              required
              autoComplete="current-password"
              value={mfaPassword}
              onChange={(event) => setMfaPassword(event.target.value)}
              disabled={mfaBusy}
            />

            <Checkbox
              id="mfa-use-recovery-code"
              label="Use a recovery code instead of an authenticator code"
              checked={mfaUseRecovery}
              onChange={(checked) => {
                setMfaUseRecovery(checked);
                setMfaCode('');
                setMfaRecoveryCode('');
                setMfaError('');
              }}
              disabled={mfaBusy}
            />

            {mfaUseRecovery ? (
              <TextField
                id="mfa-current-recovery-code"
                label="Current recovery code"
                required
                autoComplete="one-time-code"
                spellCheck={false}
                maxLength={40}
                className="font-mono"
                value={mfaRecoveryCode}
                onChange={(event) =>
                  setMfaRecoveryCode(event.target.value)
                }
                disabled={mfaBusy}
              />
            ) : (
              <OtpField
                id="mfa-current-code"
                label="Current authenticator code"
                placeholder="000000"
                value={mfaCode}
                onChange={setMfaCode}
                disabled={mfaBusy}
              />
            )}

            <Button
              type="submit"
              variant="outline"
              loading={mfaBusy}
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              Start authenticator setup
            </Button>
          </form>
        )}
      </Card>

      <Card zone="calm" className="space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck
            className="mt-0.5 h-5 w-5"
            aria-hidden="true"
          />

          <div>
            <h2 className="text-title-s font-extrabold">
              Recovery codes
            </h2>
            <p className="text-body text-text-soft">
              Create a fresh set of 10 single-use codes. Generating new
              codes invalidates every previous recovery code.
            </p>
          </div>
        </div>

        {recoveryError && (
          <Alert variant="error">{recoveryError}</Alert>
        )}
        {recoveryNotice && (
          <Alert variant="success">{recoveryNotice}</Alert>
        )}

        {newRecoveryCodes.length > 0 && (
          <div className="border-brut-thin border-ink bg-sun/20 p-4">
            <p className="text-caption font-extrabold uppercase tracking-wide">
              New recovery codes
            </p>
            <RecoveryCodeGrid codes={newRecoveryCodes} />
          </div>
        )}

        <form
          onSubmit={regenerateRecoveryCodes}
          className="space-y-4"
        >
          <OtpField
            id="recovery-regenerate-code"
            label="Authenticator code"
            placeholder="000000"
            value={recoveryCode}
            onChange={setRecoveryCode}
            disabled={recoveryBusy}
          />

          <Button
            type="submit"
            variant="outline"
            loading={recoveryBusy}
            disabled={recoveryCode.length !== 6}
          >
            Generate new recovery codes
          </Button>
        </form>
      </Card>

      <Card zone="calm" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <MonitorSmartphone
              className="mt-0.5 h-5 w-5"
              aria-hidden="true"
            />

            <div>
              <h2 className="text-title-s font-extrabold">
                Active sessions
              </h2>
              <p className="text-body text-text-soft">
                Staff sessions use the lifetime configured by the platform
                security policy. Sign out anything you do not recognise.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => void revokeOtherSessions()}
            disabled={
              sessionActionId !== '' || sessions.length <= 1
            }
          >
            Sign out other sessions
          </Button>
        </div>

        {sessionsError && <Alert variant="error">{sessionsError}</Alert>}
        {sessionsNotice && (
          <Alert variant="success">{sessionsNotice}</Alert>
        )}

        {sessionsLoading ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading staff sessions…
          </p>
        ) : sessions.length === 0 ? (
          <p className="text-body text-text-muted">
            No active staff sessions were found.
          </p>
        ) : (
          <ul className="space-y-3">
            {sessions.map((session) => (
              <li
                key={session.id}
                className="border-brut-thin border-ink bg-surface p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-extrabold">
                      {session.current ? (
                        <span className="inline-flex items-center gap-1 border-brut-thin border-ink bg-leaf/20 px-2 py-0.5 text-caption font-bold">
                          <ShieldCheck
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          This device
                        </span>
                      ) : (
                        'Staff session'
                      )}
                    </p>

                    <p className="text-caption text-text-soft">
                      Started {formatTimestamp(session.created_at)} ·
                      Last seen{' '}
                      {formatTimestamp(session.last_seen_at)} ·
                      Expires {formatTimestamp(session.expires_at)}
                    </p>

                    <p className="text-caption text-text-muted">
                      {session.ip_address || 'IP not recorded'}
                    </p>

                    {session.user_agent && (
                      <p
                        className="max-w-xl break-words text-caption text-text-muted"
                        title={session.user_agent}
                      >
                        {session.user_agent}
                      </p>
                    )}
                  </div>

                  <Button
                    type="button"
                    variant="danger"
                    size="md"
                    onClick={() => void revokeSession(session)}
                    loading={sessionActionId === session.id}
                    disabled={sessionActionId !== ''}
                  >
                    Sign out
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );

  if (embedded) {
    return <div className="space-y-6">{content}</div>;
  }

  return <PageContainer width="form">{content}</PageContainer>;
}
