import type { Metadata } from 'next';

import { ControlPlaneCustomers } from '@/components/control-plane/ControlPlaneCustomers';

export const metadata: Metadata = {
  title: {
    absolute: 'Customers | Bagg Control',
  },
  description:
    'Search customer accounts, inspect workspaces and active sessions, and manage account status in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneCustomersPage() {
  return <ControlPlaneCustomers />;
}
