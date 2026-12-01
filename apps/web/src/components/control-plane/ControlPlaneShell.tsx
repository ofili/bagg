'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2, LogOut, ShieldCheck } from 'lucide-react';

type StaffPrincipal = {
  id: string;
  email: string;
  full_name: string;
  status: string;
};

export function ControlPlaneShell({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const [staff, setStaff] = useState<StaffPrincipal | null>(null);
  const [checking, setChecking] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function verifyStaffSession() {
      try {
        const response = await fetch('/api/control/v1/auth/me', {
          credentials: 'include',
          cache: 'no-store',
        });

        if (response.status === 401 || response.status === 403) {
          router.replace(
            `/control/login?next=${encodeURIComponent(
              pathname || '/control/analytics',
            )}`,
          );
          return;
        }

        if (!response.ok) {
          throw new Error('Staff session could not be verified.');
        }

        const principal = (await response.json()) as StaffPrincipal;

        if (!cancelled) {
          setStaff(principal);
        }
      } catch {
        if (!cancelled) {
          router.replace('/control/login?reason=unavailable');
        }
      } finally {
        if (!cancelled) {
          setChecking(false);
        }
      }
    }

    void verifyStaffSession();

    return () => {
      cancelled = true;
    };
  }, [pathname, router]);

  async function logout() {
    setLoggingOut(true);

    try {
      await fetch('/api/control/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
      });
    } finally {
      router.replace('/control/login');
      router.refresh();
    }
  }

  if (checking || !staff) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#fff8ee] px-6 text-[#2b1405]">
        <div className="flex items-center gap-3 text-sm font-semibold">
          <Loader2
            className="h-5 w-5 animate-spin"
            aria-hidden="true"
          />
          Verifying staff session…
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-dvh bg-[#fff8ee] text-[#2b1405]">
      <header className="border-b-2 border-[#2b1405] bg-white">
        <div className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            href="/control/analytics"
            className="flex items-center gap-3 font-extrabold tracking-tight"
          >
            <span className="flex h-9 w-9 items-center justify-center border-2 border-[#2b1405] bg-[#ff4f8b] text-lg">
              B
            </span>

            <span>
              Bagg{' '}
              <span className="font-medium text-[#6b5642]">
                Control
              </span>
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-bold">{staff.full_name}</p>
              <p className="text-xs text-[#6b5642]">{staff.email}</p>
            </div>

            <span
              className="hidden items-center gap-1 border border-[#2b1405] px-2 py-1 text-xs font-bold sm:inline-flex"
              title="Authenticated staff session"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Staff
            </span>

            <button
              type="button"
              onClick={() => void logout()}
              disabled={loggingOut}
              className="inline-flex min-h-10 items-center gap-2 border-2 border-[#2b1405] bg-[#ffc933] px-3 text-sm font-bold shadow-[3px_3px_0_#2b1405] disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
        <nav
          aria-label="Control Plane navigation"
          className="flex flex-wrap gap-2"
        >
          <Link
            href="/control/analytics"
            aria-current={
              pathname.startsWith('/control/analytics')
                ? 'page'
                : undefined
            }
            className="border-2 border-[#2b1405] bg-[#ff4f8b] px-4 py-2 text-sm font-extrabold shadow-[3px_3px_0_#2b1405]"
          >
            Analytics
          </Link>
        </nav>

        <main id="main-content" className="min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}