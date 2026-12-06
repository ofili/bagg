'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';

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

export function ControlPlaneSettings() {
  const [identity, setIdentity] = useState<ControlPlaneMe | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;

    async function loadIdentity() {
      try {
        const result =
          await controlPlaneGetJson<ControlPlaneMe>('/me');
        if (!cancelled) {
          setIdentity(result);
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
        description="Review your Control Plane access and manage your staff password, authenticator, recovery codes, and active sessions."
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

      <ControlPlaneAccountSecurity embedded />
    </PageContainer>
  );
}
