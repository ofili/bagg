import type { Metadata } from 'next';

import { ControlPlaneResetPassword } from '@/components/control-plane/ControlPlaneResetPassword';

export const metadata: Metadata = {
  title: {
    absolute: 'Choose a new staff password | Bagg Control',
  },
  description:
    'Set a new password for your Bagg control plane staff account using a one-time email link. Saving the password signs out every other staff session.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneResetPasswordPage() {
  return <ControlPlaneResetPassword />;
}
