import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: {
    absolute: 'Bagg Control',
  },
  description: 'Internal staff tools for the Bagg control plane.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
