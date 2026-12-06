import type { Metadata } from 'next';

import { ControlPlaneCustomerDetail } from '@/components/control-plane/ControlPlaneCustomerDetail';

export const metadata: Metadata = {
  title: {
    absolute: 'Customer details | Bagg Control',
  },
  description:
    'Inspect customer workspaces, active sessions, and account status in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function ControlPlaneCustomerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ControlPlaneCustomerDetail userId={id} />;
}
