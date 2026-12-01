import type { ReactNode } from 'react';

import { CommandPaletteProvider } from '@/components/search/CommandPalette';
import { ServiceWorkerRegister } from '@/components/pwa/ServiceWorkerRegister';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { AppShell } from '@/components/shell/AppShell';
import { ToastProvider } from '@/components/ui/Toast';

/*
 * Order matters: the query cache is the outermost provider so the palette
 * and every page share it, and all of it lives only while the person is
 * signed in to the app (see QueryProvider).
 */
export default function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <QueryProvider>
      <ToastProvider>
        <CommandPaletteProvider>
          <AppShell>{children}</AppShell>
        </CommandPaletteProvider>
      </ToastProvider>

      <ServiceWorkerRegister />
    </QueryProvider>
  );
}
