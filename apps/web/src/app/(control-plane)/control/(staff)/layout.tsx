
import type { ReactNode } from 'react';

import { ControlPlaneProviders } from '@/components/control-plane/ControlPlaneProviders';
import { ControlPlaneShell } from '@/components/control-plane/ControlPlaneShell';

export default function StaffControlLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <ControlPlaneProviders>
      <ControlPlaneShell>{children}</ControlPlaneShell>
    </ControlPlaneProviders>
  );
}