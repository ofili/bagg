'use client';

import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  BarChart3,
  Building2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileSearch,
  Loader2,
  LogOut,
  Menu,
  Paperclip,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  Users,
  X,
} from 'lucide-react';

import { BagMark } from '@/components/brand';
import {
  ControlPlaneQuickJump,
  type QuickJumpNavItem,
} from '@/components/control-plane/ControlPlaneQuickJump';
import { cn } from '@/lib/cn';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
  controlPlaneRequest,
} from '@/lib/control-plane-api';

const SIDEBAR_STORAGE_KEY = 'bagg-control-sidebar-collapsed';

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

type NavIcon = ComponentType<{
  className?: string;
  'aria-hidden'?: boolean;
}>;

type NavItem = {
  href: string;
  label: string;
  group: string;
  icon: NavIcon;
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
        icon: BarChart3,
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
        icon: Building2,
        permission: 'workspaces.read',
      },
      {
        href: '/control/customers',
        label: 'Customers',
        group: 'Tenants',
        icon: Users,
        permission: 'customers.read',
      },
      {
        href: '/control/billing',
        label: 'Billing',
        group: 'Tenants',
        icon: CreditCard,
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
        icon: Activity,
        permission: 'control_plane.operations.read',
      },
      {
        href: '/control/attachments',
        label: 'Attachments',
        group: 'Operations',
        icon: Paperclip,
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
        icon: UserCog,
        permission: 'staff.accounts.manage',
        defaultVisible: true,
      },
      {
        href: '/control/audit',
        label: 'Audit log',
        group: 'Governance',
        icon: FileSearch,
        permission: 'audit.platform.read',
      },
      {
        href: '/control/security',
        label: 'Security',
        group: 'Governance',
        icon: ShieldAlert,
        permission: 'security.incidents.assign',
      },
    ],
  },
];

const SETTINGS_NAV_ITEM: NavItem = {
  href: '/control/settings',
  label: 'Settings',
  group: 'Account',
  icon: Settings,
  defaultVisible: true,
};

function isRouteActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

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
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(
        window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true',
      );
    } catch {
      // Default to expanded sidebar when localStorage is unavailable.
    }
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  function toggleSidebar() {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Keep in-memory state.
      }
      return next;
    });
  }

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
    () => [
      ...visibleGroups.flatMap((section) =>
        section.items.map((item) => ({
          href: item.href,
          label: item.label,
          group: section.group,
        })),
      ),
      {
        href: SETTINGS_NAV_ITEM.href,
        label: SETTINGS_NAV_ITEM.label,
        group: SETTINGS_NAV_ITEM.group,
      },
    ],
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

  const settingsActive = isRouteActive(pathname, SETTINGS_NAV_ITEM.href);

  function renderNavLinks(isCollapsed: boolean) {
    return (
      <div className="space-y-5">
        {visibleGroups.map((section) => (
          <div key={section.group} className="space-y-1">
            {!isCollapsed && (
              <p className="px-3 text-[11px] font-extrabold uppercase tracking-wider text-text-muted">
                {section.group}
              </p>
            )}
            <ul className="space-y-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = isRouteActive(pathname, item.href);

                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      aria-label={item.label}
                      title={isCollapsed ? item.label : undefined}
                      className={cn(
                        'flex min-h-11 items-center gap-3 rounded-btn border-brut-thin px-3 text-body transition-colors',
                        isCollapsed && 'justify-center px-0',
                        active
                          ? 'border-ink bg-pink font-extrabold text-on-pink shadow-brut-sm'
                          : 'border-transparent font-medium text-text hover:bg-surface-tint',
                      )}
                    >
                      <Icon
                        aria-hidden
                        className="h-[18px] w-[18px] shrink-0"
                      />
                      {!isCollapsed && (
                        <span className="truncate">{item.label}</span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh bg-cream text-text">
      <a
        href="#main-content"
        className="sr-only z-[100] rounded-btn border-brut border-ink bg-surface px-4 py-3 font-bold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to main content
      </a>

      <aside
        id="control-sidebar"
        aria-label="Control Plane sidebar"
        className={cn(
          'hidden shrink-0 flex-col border-r-2 border-solid border-ink bg-surface md:flex',
          'sticky top-0 h-dvh transition-[width] duration-150 ease-out',
          collapsed ? 'w-[72px]' : 'w-64',
        )}
      >
        <div
          className={cn(
            'flex h-16 shrink-0 items-center border-b-2 border-solid border-ink',
            collapsed ? 'justify-center px-2' : 'justify-between px-4',
          )}
        >
          {collapsed ? (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Expand sidebar"
              aria-expanded={false}
              aria-controls="control-sidebar"
              title="Expand sidebar"
              className="group relative flex h-10 w-10 shrink-0 items-center justify-center rounded-btn border-brut-thin border-ink bg-surface text-ink shadow-brut-sm hover:bg-surface-tint"
            >
              <span className="flex items-center justify-center transition-all duration-150 group-hover:scale-75 group-hover:opacity-0">
                <BagMark size={28} />
              </span>
              <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-all duration-150 group-hover:opacity-100">
                <ChevronRight
                  className="h-5 w-5 text-ink"
                  aria-hidden="true"
                />
              </span>
            </button>
          ) : (
            <>
              <Link
                href="/control/analytics"
                className="flex min-w-0 items-center gap-2.5 font-extrabold tracking-tight"
              >
                <BagMark size={32} />
                <span className="truncate">
                  Bagg{' '}
                  <span className="font-medium text-text-soft">
                    Control
                  </span>
                </span>
              </Link>

              <button
                type="button"
                onClick={toggleSidebar}
                aria-label="Collapse sidebar"
                aria-expanded={true}
                aria-controls="control-sidebar"
                title="Collapse sidebar"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-btn border-brut-thin border-ink bg-surface text-ink shadow-brut-sm hover:bg-surface-tint"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        <nav
          aria-label="Control Plane navigation"
          className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
        >
          {renderNavLinks(collapsed)}
        </nav>

        <div
          className={cn(
            'mx-3 mb-3 mt-2 border-t-brut border-ink pt-3',
            !collapsed && 'lg:mx-4',
          )}
        >
          <Link
            href={SETTINGS_NAV_ITEM.href}
            aria-current={settingsActive ? 'page' : undefined}
            aria-label={SETTINGS_NAV_ITEM.label}
            title={collapsed ? SETTINGS_NAV_ITEM.label : undefined}
            className={cn(
              'flex min-h-11 items-center gap-3 rounded-btn border-brut-thin px-3 text-body transition-colors',
              collapsed && 'justify-center px-0',
              settingsActive
                ? 'border-ink bg-pink font-extrabold text-on-pink shadow-brut-sm'
                : 'border-transparent font-medium text-text hover:bg-surface-tint',
            )}
          >
            <Settings
              aria-hidden
              className="h-[18px] w-[18px] shrink-0"
            />
            {!collapsed && <span>{SETTINGS_NAV_ITEM.label}</span>}
          </Link>
        </div>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Control Plane mobile navigation"
        >
          <div
            className="fixed inset-0 bg-ink/40"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 flex h-full w-72 flex-col border-r-2 border-ink bg-surface">
            <div className="flex h-16 items-center justify-between border-b-2 border-ink px-4">
              <Link
                href="/control/analytics"
                className="flex items-center gap-2.5 font-extrabold"
              >
                <BagMark size={32} />
                <span>
                  Bagg{' '}
                  <span className="font-medium text-text-soft">
                    Control
                  </span>
                </span>
              </Link>
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setMobileOpen(false)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-btn border-brut-thin border-ink bg-surface hover:bg-surface-tint"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
              {renderNavLinks(false)}
            </div>
            <div className="border-t-brut border-ink p-3">
              <Link
                href={SETTINGS_NAV_ITEM.href}
                aria-current={settingsActive ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center gap-3 rounded-btn border-brut-thin px-3 text-body',
                  settingsActive
                    ? 'border-ink bg-pink font-extrabold text-on-pink shadow-brut-sm'
                    : 'border-transparent font-medium text-text hover:bg-surface-tint',
                )}
              >
                <Settings
                  aria-hidden
                  className="h-[18px] w-[18px] shrink-0"
                />
                <span>{SETTINGS_NAV_ITEM.label}</span>
              </Link>
            </div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-4 border-b-2 border-solid border-ink bg-surface px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="inline-flex h-10 w-10 items-center justify-center rounded-btn border-brut-thin border-ink bg-surface hover:bg-surface-tint md:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>

            <span className="inline-flex items-center gap-1.5 border-brut-thin border-ink bg-surface-tint px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Staff Console
            </span>
          </div>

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
              <p className="text-sm font-bold leading-tight">
                {staff.full_name}
              </p>
              <p className="text-xs text-text-soft">{staff.email}</p>
            </div>

            <button
              type="button"
              onClick={() => void logout()}
              disabled={loggingOut}
              className="inline-flex min-h-11 items-center gap-2 rounded-btn border-brut border-ink bg-sun px-3 text-sm font-bold text-on-sun shadow-brut disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8"
        >
          <div className="mx-auto max-w-6xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
