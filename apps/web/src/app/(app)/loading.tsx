import { PageContainer, Skeleton } from '@/components/ui';

/*
 * Shown instantly while the next screen's code and data are on the way, so
 * a tap always gets a response. The shell (sidebar, header, tab bar) stays
 * put around it because this file sits inside (app)/layout.tsx.
 */
export default function AppLoading() {
  return (
    <PageContainer aria-busy="true">
      <span role="status" className="sr-only">
        Loading
      </span>

      <div className="space-y-2">
        <Skeleton className="h-8 w-48 max-w-full" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>

      <div className="space-y-3">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </div>
    </PageContainer>
  );
}
