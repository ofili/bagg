'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Settings2, ShieldCheck } from 'lucide-react';

import {
  Alert,
  Button,
  Card,
  NumberField,
  PageContainer,
  PageHeader,
  TextField,
} from '@/components/ui';
import { ControlPlaneAccountSecurity } from '@/components/control-plane/ControlPlaneAccountSecurity';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
  controlPlanePatchJson,
} from '@/lib/control-plane-api';
import { useControlPlaneStepUp } from './ControlPlaneStepUp';

type ControlPlaneMe = {
  staff: {
    id: string;
    email: string;
    full_name: string;
    status: string;
  };
  access?: {
    roles?: string[];
    permissions?: string[];
  };
};

type PlatformSettings = {
  environment: string;
  admin_email_domain: string;
  session_hours: number;
  max_password_failures: number;
  password_lock_minutes: number;
  password_reset_minutes: number;
  owner_recovery_configured: boolean;
};

type EditableSettingKey =
  | 'session_hours'
  | 'max_password_failures'
  | 'password_lock_minutes'
  | 'password_reset_minutes';

type SettingsDraft = Record<EditableSettingKey, string>;

const EDITABLE_SETTING_KEYS: EditableSettingKey[] = [
  'session_hours',
  'max_password_failures',
  'password_lock_minutes',
  'password_reset_minutes',
];

function draftFromSettings(settings: PlatformSettings): SettingsDraft {
  return {
    session_hours: String(settings.session_hours),
    max_password_failures: String(settings.max_password_failures),
    password_lock_minutes: String(settings.password_lock_minutes),
    password_reset_minutes: String(settings.password_reset_minutes),
  };
}

function readError(error: unknown, fallback: string) {
  return error instanceof ControlPlaneApiError
    ? error.message
    : fallback;
}

export function ControlPlaneSettings() {
  const [identity, setIdentity] = useState<ControlPlaneMe | null>(
    null,
  );
  const [platformSettings, setPlatformSettings] =
    useState<PlatformSettings | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const stepUp = useControlPlaneStepUp();

  useEffect(() => {
    let cancelled = false;

    async function loadIdentity() {
      try {
        const result =
          await controlPlaneGetJson<ControlPlaneMe>('/me');
        if (cancelled) return;
        setIdentity(result);

        if (
          result.access?.permissions?.includes(
            'platform.settings.manage',
          )
        ) {
          try {
            const config =
              await controlPlaneGetJson<PlatformSettings>(
                '/settings',
              );
            if (!cancelled) {
              setPlatformSettings(config);
              setDraft(draftFromSettings(config));
            }
          } catch {
            // Optional platform configuration summary.
          }
        }
      } catch {
        // Shell already guards the session; access summary is supplementary.
      }
    }

    void loadIdentity();

    return () => {
      cancelled = true;
    };
  }, []);

  const roles = identity?.access?.roles ?? [];
  const permissions = identity?.access?.permissions ?? [];
  const canManageSettings = permissions.includes(
    'platform.settings.manage',
  );

  function applySettings(next: PlatformSettings) {
    setPlatformSettings(next);
    setDraft(draftFromSettings(next));
  }

  function updateDraft(key: EditableSettingKey, value: string) {
    setDraft((current) =>
      current ? { ...current, [key]: value } : current,
    );
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !platformSettings || !draft) return;

    setSaveError('');
    setSaveNotice('');

    if (reason.trim().length < 5) {
      setSaveError(
        'Enter a reason of at least 5 characters for the audit trail.',
      );
      return;
    }

    const parsed = {} as Record<EditableSettingKey, number>;
    for (const key of EDITABLE_SETTING_KEYS) {
      const value = Number(draft[key].trim());
      if (!Number.isInteger(value)) {
        setSaveError('Every security setting must be a whole number.');
        return;
      }
      parsed[key] = value;
    }

    const changes: Partial<Record<EditableSettingKey, number>> = {};
    for (const key of EDITABLE_SETTING_KEYS) {
      if (parsed[key] !== platformSettings[key]) {
        changes[key] = parsed[key];
      }
    }

    if (Object.keys(changes).length === 0) {
      setSaveError('Change at least one setting before saving.');
      return;
    }

    setSaving(true);
    try {
      const proof = await stepUp.request({
        purpose: 'platform.settings.manage',
        actionLabel: 'update platform security settings',
        description:
          'These values govern staff session lifetime, lockouts, and password reset windows.',
      });

      if (!proof) return;

      const updated = await controlPlanePatchJson<PlatformSettings>(
        '/settings',
        {
          ...changes,
          reason: reason.trim(),
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );
      applySettings(updated);
      setReason('');
      setSaveNotice('Platform security settings updated.');
    } catch (err) {
      setSaveError(
        readError(err, 'We could not update platform settings.'),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Control Plane"
        title="Settings"
        description="Review your Control Plane access, platform security policy, and your staff password, authenticator, recovery codes, and active sessions."
      />

      {identity && (
        <Card zone="calm" className="space-y-3">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="mt-0.5 h-5 w-5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-title-s font-extrabold">
                Staff access &amp; governance
              </h2>
              <p className="text-body text-text-soft">
                Signed in as {identity.staff.full_name} (
                {identity.staff.email}).
              </p>
            </div>
          </div>

          <div className="space-y-1 text-body">
            <p>
              <span className="font-bold">Assigned roles:</span>{' '}
              {roles.length > 0 ? roles.join(', ') : 'None assigned'}
            </p>
            <p className="text-caption text-text-muted">
              {permissions.length} platform{' '}
              {permissions.length === 1 ? 'permission' : 'permissions'}{' '}
              active.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 text-body font-bold">
            {permissions.includes('staff.accounts.manage') && (
              <Link href="/control/staff" className="underline">
                Manage staff accounts &amp; roles
              </Link>
            )}
            {permissions.includes('audit.platform.read') && (
              <Link href="/control/audit" className="underline">
                View platform audit log
              </Link>
            )}
            {permissions.includes('control_plane.operations.read') && (
              <Link href="/control/operations" className="underline">
                View background operations
              </Link>
            )}
          </div>
        </Card>
      )}

      {platformSettings && (
        <Card zone="calm" className="space-y-4">
          <div className="flex items-start gap-3">
            <Settings2
              className="mt-0.5 h-5 w-5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-title-s font-extrabold">
                Platform security policy
              </h2>
              <p className="text-body text-text-soft">
                Session lifetime changes apply to newly issued staff
                sessions. Existing sessions retain their recorded expiry
                unless explicitly revoked. Lockout thresholds and durations
                govern subsequent authentication attempts and future
                lockouts. Password reset-link lifetime applies to newly
                issued links.
              </p>
            </div>
          </div>

          <dl className="grid gap-2 text-body sm:grid-cols-2">
            <div>
              <dt className="text-caption text-text-muted">
                Environment
              </dt>
              <dd className="font-bold uppercase">
                {platformSettings.environment}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-muted">
                Allowed staff email domain
              </dt>
              <dd className="font-bold">
                @{platformSettings.admin_email_domain}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-muted">
                Break-glass owner recovery
              </dt>
              <dd className="font-bold">
                {platformSettings.owner_recovery_configured
                  ? 'Configured'
                  : 'Not configured'}
              </dd>
            </div>
          </dl>

          {canManageSettings && draft && (
            <>
              {saveError && <Alert variant="error">{saveError}</Alert>}
              {saveNotice && (
                <Alert variant="success">{saveNotice}</Alert>
              )}

              <form onSubmit={saveSettings} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <NumberField
                    id="settings-session-hours"
                    label="Staff session lifetime"
                    required
                    min={1}
                    max={168}
                    step={1}
                    suffix="hours"
                    hint="Between 1 and 168 hours."
                    value={draft.session_hours}
                    onChange={(event) =>
                      updateDraft('session_hours', event.target.value)
                    }
                    disabled={saving}
                  />

                  <NumberField
                    id="settings-max-failures"
                    label="Failed attempts before lockout"
                    required
                    min={3}
                    max={20}
                    step={1}
                    suffix="tries"
                    hint="Between 3 and 20 attempts."
                    value={draft.max_password_failures}
                    onChange={(event) =>
                      updateDraft(
                        'max_password_failures',
                        event.target.value,
                      )
                    }
                    disabled={saving}
                  />

                  <NumberField
                    id="settings-lock-minutes"
                    label="Password lockout duration"
                    required
                    min={1}
                    max={1440}
                    step={1}
                    suffix="min"
                    hint="Between 1 minute and 24 hours."
                    value={draft.password_lock_minutes}
                    onChange={(event) =>
                      updateDraft(
                        'password_lock_minutes',
                        event.target.value,
                      )
                    }
                    disabled={saving}
                  />

                  <NumberField
                    id="settings-reset-minutes"
                    label="Password reset link lifetime"
                    required
                    min={5}
                    max={1440}
                    step={1}
                    suffix="min"
                    hint="Between 5 minutes and 24 hours."
                    value={draft.password_reset_minutes}
                    onChange={(event) =>
                      updateDraft(
                        'password_reset_minutes',
                        event.target.value,
                      )
                    }
                    disabled={saving}
                  />
                </div>

                <TextField
                  id="settings-change-reason"
                  label="Reason for change"
                  required
                  minLength={5}
                  maxLength={500}
                  hint="Recorded with the before and after values in the platform audit log."
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={saving}
                />

                <Button type="submit" loading={saving}>
                  Save security policy
                </Button>
              </form>
            </>
          )}
        </Card>
      )}

      <ControlPlaneAccountSecurity embedded />
      {stepUp.dialog}
    </PageContainer>
  );
}
