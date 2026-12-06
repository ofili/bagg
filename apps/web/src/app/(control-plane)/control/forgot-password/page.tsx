import type { Metadata } from 'next';

import { ControlPlaneForgotPassword } from '@/components/control-plane/ControlPlaneForgotPassword';

export const metadata: Metadata = {
  title: {
    absolute: 'Staff password recovery | Bagg Control',
  },
  description:
    'Request a one-time link to reset the password for an active Bagg control plane staff account. Recovery links expire after 30 minutes and can be used once.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneForgotPasswordPage() {
  return <ControlPlaneForgotPassword />;
}
