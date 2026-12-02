import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';

import { ControlPlaneLoginForm } from '@/components/control-plane/ControlPlaneLoginForm';

export const metadata: Metadata = {
  title: {
    absolute: 'Staff sign in | Bagg Control',
  },
  description:
    'Sign in to the Bagg control plane with your staff email, password and authenticator code. Staff access only; sessions are separate from customer accounts.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function ControlPlaneLoginPage() {
  return (
    <Suspense
      fallback={
        <div
          className="flex min-h-dvh items-center justify-center bg-cream"
          data-theme="light"
        >
          <Loader2
            className="h-6 w-6 animate-spin text-text-muted"
            aria-label="Loading staff sign-in"
          />
        </div>
      }
    >
      <ControlPlaneLoginForm />
    </Suspense>
  );
}
