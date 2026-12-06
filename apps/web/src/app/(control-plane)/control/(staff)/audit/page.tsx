import type { Metadata } from 'next';

import { ControlPlaneAuditLog } from '@/components/control-plane/ControlPlaneAuditLog';

export const metadata: Metadata = {
  title: {
    absolute: 'Audit log | Bagg Control',
  },
  description:
    'Inspect append-only Control Plane audit events across staff auth, RBAC, and operations.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneAuditLogPage() {
  return <ControlPlaneAuditLog />;
}
