import type { Metadata } from 'next';

import { ControlPlaneWorkspaceDetail } from '@/components/control-plane/ControlPlaneWorkspaceDetail';

export const metadata: Metadata = {
  title: {
    absolute: 'Workspace details | Bagg Control',
  },
  description:
    'Inspect workspace plan state and manage entitlement overrides in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function ControlPlaneWorkspaceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ControlPlaneWorkspaceDetail workspaceId={id} />;
}
