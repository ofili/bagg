import type { Metadata } from 'next';

import { ControlPlaneOperations } from '@/components/control-plane/ControlPlaneOperations';

export const metadata: Metadata = {
  title: {
    absolute: 'Operations | Bagg Control',
  },
  description:
    'Monitor background worker health and queue diagnostics in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneOperationsPage() {
  return <ControlPlaneOperations />;
}
