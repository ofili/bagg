import type { Metadata } from 'next';

import { ControlPlaneWorkspaces } from '@/components/control-plane/ControlPlaneWorkspaces';

export const metadata: Metadata = {
  title: {
    absolute: 'Workspaces | Bagg Control',
  },
  description:
    'Search customer workspaces, review plans, and manage entitlement overrides in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneWorkspacesPage() {
  return <ControlPlaneWorkspaces />;
}
