import type { Metadata } from 'next';

import { ControlPlaneAttachments } from '@/components/control-plane/ControlPlaneAttachments';

export const metadata: Metadata = {
  title: {
    absolute: 'Attachments | Bagg Control',
  },
  description:
    'Inspect registered attachments, quarantine suspicious files, and enforce retention and access policies in the Bagg Control Plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneAttachmentsPage() {
  return <ControlPlaneAttachments />;
}
