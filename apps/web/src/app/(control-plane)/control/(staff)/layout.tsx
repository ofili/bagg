import type { ReactNode } from 'react';

import { ControlPlaneShell } from '@/components/control-plane/ControlPlaneShell';

export default function StaffControlLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <ControlPlaneShell>{children}</ControlPlaneShell>;
}