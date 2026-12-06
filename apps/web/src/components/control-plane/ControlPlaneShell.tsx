'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2, LogOut, ShieldCheck } from 'lucide-react';

import { BagMark } from '@/components/brand';
import {
  ControlPlaneQuickJump,
  type QuickJumpNavItem,
} from '@/components/control-plane/ControlPlaneQuickJump';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
  controlPlaneRequest,
} from '@/lib/control-plane-api';

type StaffPrincipal = {
  id: string;
  email: string;
  full_name: string;
  status: string;
};

type ControlPlaneIdentity = {
  access?: {
    permissions?: string[];
  };
};

type NavItem = {
  href: string;
  label: string;
  group: string;
  permission?: string;
  defaultVisible?: boolean;
};

const CONTROL_PLANE_NAV_GROUPS: Array<{
  group: string;
  items: NavItem[];
}> = [
  {
    group: 'Overview',
    items: [
      {
        href: '/control/analytics',
        label: 'Analytics',
        group: 'Overview',
        permission: 'control_plane.analytics.read',
        defaultVisible: true,
      },
    ],
  },
  {
    group: 'Tenants',
    items: [
      {
        href: '/control/workspaces',
        label: 'Workspaces',
        group: 'Tenants',
        permission: 'workspaces.read',
      },
      {
        href: '/control/customers',
        label: 'Customers',
        group: 'Tenants',
        permission: 'customers.read',
      },
      {
        href: '/control/billing',
        label: 'Billing',
        group: 'Tenants',
        permission: 'billing.subscriptions.read',
      },
    ],
  },
  {
    group: 'Operations',
    items: [
      {
        href: '/control/operations',
        label: 'Operations',
        group: 'Operations',
        permission: 'control_plane.operations.read',
      },
      {
        href: '/control/attachments',
        label: 'Attachments',
        group: 'Operations',
        permission: 'attachments.quarantine',
      },
    ],
  },
  {
    group: 'Governance',
    items: [
      {
        href: '/control/staff',
        label: 'Staff accounts',
        group: 'Governance',
        permission: 'staff.accounts.manage',
        defaultVisible: true,
      },
      {
        href: '/control/audit',
        label: 'Audit log',
        group: 'Governance',
        permission: 'audit.platform.read',
      },
      {
        href: '/control/security',
        label: 'Security',
        group: 'Governance',
        permission: 'security.incidents.assign',
      },
    ],
  },
  {
    group: 'Account',
    items: [
      {
        href: '/control/settings',
        label: 'Settings',
        group: 'Account',
        defaultVisible: true,
      },
    ],
  },
];

export function ControlPlaneShell({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const [staff, setStaff] = useState<StaffPrincipal | null>(null);
  const [permissions, setPermissions] = useState<string[] | null>(
    null,
  );
  const [checking, setChecking] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function verifyStaffSession() {
      try {
        const principal = await controlPlaneGetJson<StaffPrincipal>(
          '/auth/me',
        );

        if (cancelled) return;
        setStaff(principal);

        try {
          const identity =
            await controlPlaneGetJson<ControlPlaneIdentity>('/me');

          if (
            !cancelled &&
            Array.isArray(identity?.access?.permissions)
          ) {
            setPermissions(identity.access.permissions);
          }
        } catch {
          // Optional permission lookup; nav falls back to default items.
        }
      } catch (error) {
        if (cancelled) return;

        if (
          error instanceof ControlPlaneApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          router.replace(
            `/control/login?reason=expired&next=${encodeURIComponent(
              pathname || '/control/analytics',
            )}`,
          );
          return;
        }

        router.replace('/control/login?reason=unavailable');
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

  const visibleGroups = useMemo(() => {
    return CONTROL_PLANE_NAV_GROUPS.map((section) => ({
      group: section.group,
      items: section.items.filter((item) => {
        if (permissions === null) {
          return Boolean(item.defaultVisible);
        }

        return (
          !item.permission || permissions.includes(item.permission)
        );
      }),
    })).filter((section) => section.items.length > 0);
  }, [permissions]);

  const quickJumpItems = useMemo<QuickJumpNavItem[]>(
    () =>
      visibleGroups.flatMap((section) =>
        section.items.map((item) => ({
          href: item.href,
          label: item.label,
          group: section.group,
        })),
      ),
    [visibleGroups],
  );

  async function logout() {
    setLoggingOut(true);

    try {
      await controlPlaneRequest('/auth/logout', {
        method: 'POST',
      });
    } finally {
      router.replace('/control/login?reason=signed-out');
      router.refresh();
    }
  }

  if (checking || !staff) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-cream px-6 text-text">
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
    <div className="min-h-dvh bg-cream text-text">
      <header className="border-b-brut border-ink bg-surface">
        <div className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            href="/control/analytics"
            className="flex min-h-11 items-center gap-3 font-extrabold tracking-tight"
          >
            <BagMark size={36} />

            <span>
              Bagg{' '}
              <span className="font-medium text-text-soft">
                Control
              </span>
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <ControlPlaneQuickJump
              navItems={quickJumpItems}
              canSearchWorkspaces={
                permissions !== null &&
                permissions.includes('workspaces.read')
              }
              canSearchStaff={
                permissions !== null &&
                permissions.includes('staff.accounts.manage')
              }
            />

            <div className="hidden text-right sm:block">
              <p className="text-sm font-bold">{staff.full_name}</p>
              <p className="text-xs text-text-soft">{staff.email}</p>
            </div>

            <span
              className="hidden items-center gap-1 border-brut-thin border-ink px-2 py-1 text-xs font-bold sm:inline-flex"
              title="Authenticated staff session"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Staff
            </span>

            <button
              type="button"
              onClick={() => void logout()}
              disabled={loggingOut}
              className="inline-flex min-h-11 items-center gap-2 rounded-btn border-brut border-ink bg-sun px-3 text-sm font-bold text-on-sun shadow-brut disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8">
        <aside className="mb-6 lg:mb-0">
          <nav
            aria-label="Control Plane navigation"
            className="flex flex-wrap gap-4 lg:flex-col lg:gap-5"
          >
            {visibleGroups.map((section) => (
              <div key={section.group} className="space-y-1.5">
                <p className="px-2 text-caption font-extrabold uppercase tracking-wide text-text-muted">
                  {section.group}
                </p>
                <div className="flex flex-wrap gap-2 lg:flex-col lg:gap-1.5">
                  {section.items.map((item) => {
                    const active = pathname.startsWith(item.href);

                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={
                          active
                            ? 'inline-flex min-h-11 items-center rounded-btn border-brut border-ink bg-pink px-4 text-sm font-extrabold text-on-pink shadow-brut lg:w-full'
                            : 'inline-flex min-h-11 items-center rounded-btn border-brut-thin border-ink bg-surface px-4 text-sm font-bold text-text hover:bg-surface-tint lg:w-full'
                        }
                      >
                        {item.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>

        <main id="main-content" className="min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
