'use client';

import { useEffect } from 'react';
import Link from 'next/link';

import { ErrorState, PageContainer, buttonStyles } from '@/components/ui';

/*
 * Catches a screen that crashes while rendering, so the person keeps the
 * sidebar and tab bar and can try again or go home, instead of seeing a
 * blank page.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <PageContainer width="form">
      <ErrorState
        title="This screen hit a snag"
        description="We could not show this page. Try again, or head back to your dashboard."
        onRetry={reset}
        action={
          <Link href="/dashboard" className={buttonStyles({ variant: 'outline' })}>
            Back to dashboard
          </Link>
        }
      />
    </PageContainer>
  );
}
