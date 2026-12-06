import type { Metadata } from 'next';

import { ControlPlaneBilling } from '@/components/control-plane/ControlPlaneBilling';

export const metadata: Metadata = {
  title: {
    absolute: 'Billing | Bagg Control',
  },
  description:
    'Investigate subscriptions, checkouts, failed payments, and webhook reconciliation in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneBillingPage() {
  return <ControlPlaneBilling />;
}
