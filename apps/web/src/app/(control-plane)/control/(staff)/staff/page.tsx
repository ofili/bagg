import type { Metadata } from 'next';

import { ControlPlaneStaffAccounts } from '@/components/control-plane/ControlPlaneStaffAccounts';

export const metadata: Metadata = {
  title: {
    absolute: 'Staff accounts | Bagg Control',
  },
  description:
    'Invite Bagg control plane staff, re-issue activation links, reset credentials, clear password locks, and suspend or disable staff access with a full audit trail.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneStaffAccountsPage() {
  return <ControlPlaneStaffAccounts />;
}
