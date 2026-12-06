import type { Metadata } from 'next';

import { ControlPlaneAccountSecurity } from '@/components/control-plane/ControlPlaneAccountSecurity';

export const metadata: Metadata = {
  title: {
    absolute: 'Your staff security | Bagg Control',
  },
  description:
    'Change your Bagg control plane password, replace your authenticator, regenerate recovery codes, and review or sign out active staff sessions.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneAccountSecurityPage() {
  return <ControlPlaneAccountSecurity />;
}
