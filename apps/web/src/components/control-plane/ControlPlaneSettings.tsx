'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Settings2, ShieldCheck } from 'lucide-react';

import {
  Card,
  PageContainer,
  PageHeader,
} from '@/components/ui';
import { ControlPlaneAccountSecurity } from '@/components/control-plane/ControlPlaneAccountSecurity';
import { controlPlaneGetJson } from '@/lib/control-plane-api';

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

export function ControlPlaneSettings() {
  const [identity, setIdentity] = useState<ControlPlaneMe | null>(
    null,
  );
  const [platformSettings, setPlatformSettings] =
    useState<PlatformSettings | null>(null);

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
        <Card zone="calm" className="space-y-3">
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
                Active server-enforced configuration for the Bagg
                Control Plane.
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
                Staff session lifetime
              </dt>
              <dd className="font-bold">
                {platformSettings.session_hours} hours
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-muted">
                Password lockout policy
              </dt>
              <dd className="font-bold">
                {platformSettings.max_password_failures} attempts →{' '}
                {platformSettings.password_lock_minutes} min lock
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-muted">
                Password reset link TTL
              </dt>
              <dd className="font-bold">
                {platformSettings.password_reset_minutes} minutes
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
        </Card>
      )}

      <ControlPlaneAccountSecurity embedded />
    </PageContainer>
  );
}
