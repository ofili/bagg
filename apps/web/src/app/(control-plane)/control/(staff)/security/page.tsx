import type { Metadata } from 'next';

import { ControlPlaneSecurity } from '@/components/control-plane/ControlPlaneSecurity';

export const metadata: Metadata = {
  title: {
    absolute: 'Security | Bagg Control',
  },
  description:
    'Triage security incidents, review risk-classified events, and execute session or account interventions in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneSecurityPage() {
  return <ControlPlaneSecurity />;
}
