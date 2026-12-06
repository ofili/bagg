import type { Metadata } from 'next';

import { ControlPlaneSettings } from '@/components/control-plane/ControlPlaneSettings';

export const metadata: Metadata = {
  title: {
    absolute: 'Settings | Bagg Control',
  },
  description:
    'Control Plane staff access overview, password, authenticator, recovery codes, and active sessions.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneSettingsPage() {
  return <ControlPlaneSettings />;
}
