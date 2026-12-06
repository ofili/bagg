'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import { Building2, Compass, Search, Users, X } from 'lucide-react';

import { controlPlaneGetJson } from '@/lib/control-plane-api';

export type QuickJumpNavItem = {
  href: string;
  label: string;
  group: string;
};

type WorkspaceHit = {
  id: string;
  business_name: string;
  owner: { email: string };
};

type StaffHit = {
  id: string;
  email: string;
  full_name: string;
  status: string;
};

type JumpEntry = {
  key: string;
  label: string;
  subtitle: string;
  href: string;
  kind: 'page' | 'workspace' | 'staff';
};

export function ControlPlaneQuickJump({
  navItems,
  canSearchWorkspaces,
  canSearchStaff,
}: {
  navItems: QuickJumpNavItem[];
  canSearchWorkspaces: boolean;
  canSearchStaff: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [workspaces, setWorkspaces] = useState<WorkspaceHit[]>([]);
  const [staff, setStaff] = useState<StaffHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setWorkspaces([]);
      setStaff([]);
      setActiveIndex(0);
      return;
    }

    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setWorkspaces([]);
      setStaff([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const needle = trimmed.toLowerCase();

      if (canSearchWorkspaces) {
        try {
          const hits = await controlPlaneGetJson<WorkspaceHit[]>(
            `/workspaces?q=${encodeURIComponent(trimmed)}&limit=6`,
          );
          if (!cancelled) setWorkspaces(hits);
        } catch {
          if (!cancelled) setWorkspaces([]);
        }
      }

      if (canSearchStaff) {
        try {
          const hits = await controlPlaneGetJson<StaffHit[]>(
            '/staff/accounts?limit=50',
          );
          if (!cancelled) {
            setStaff(
              hits
                .filter(
                  (item) =>
                    item.email.toLowerCase().includes(needle) ||
                    item.full_name.toLowerCase().includes(needle),
                )
                .slice(0, 5),
            );
          }
        } catch {
          if (!cancelled) setStaff([]);
        }
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canSearchStaff, canSearchWorkspaces, open, query]);

  const entries = useMemo<JumpEntry[]>(() => {
    const needle = query.trim().toLowerCase();

    const pageEntries: JumpEntry[] = navItems
      .filter(
        (item) =>
          !needle ||
          item.label.toLowerCase().includes(needle) ||
          item.group.toLowerCase().includes(needle),
      )
      .map((item) => ({
        key: `page:${item.href}`,
        label: item.label,
        subtitle: item.group,
        href: item.href,
        kind: 'page',
      }));

    const workspaceEntries: JumpEntry[] = workspaces.map((ws) => ({
      key: `ws:${ws.id}`,
      label: ws.business_name,
      subtitle: `${ws.owner.email} · ${ws.id}`,
      href: `/control/workspaces/${ws.id}`,
      kind: 'workspace',
    }));

    const staffEntries: JumpEntry[] = staff.map((member) => ({
      key: `staff:${member.id}`,
      label: member.full_name,
      subtitle: `${member.email} · ${member.status}`,
      href: '/control/staff',
      kind: 'staff',
    }));

    return [...pageEntries, ...workspaceEntries, ...staffEntries];
  }, [navItems, query, staff, workspaces]);

  function navigateTo(href: string) {
    setOpen(false);
    router.push(href);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      return;
    }

    if (entries.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % entries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(
        (prev) => (prev - 1 + entries.length) % entries.length,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = entries[activeIndex] ?? entries[0];
      if (target) navigateTo(target.href);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center gap-2 rounded-btn border-brut-thin border-ink bg-surface px-3 text-sm font-bold text-text hover:bg-surface-tint"
      >
        <Search className="h-4 w-4" aria-hidden="true" />
        <span className="hidden md:inline">Quick jump</span>
        <kbd className="hidden border-brut-thin border-ink bg-surface-tint px-1.5 py-0.5 text-xs font-extrabold md:inline">
          Ctrl+K
        </kbd>
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Control Plane quick jump"
          className="fixed inset-0 z-50 flex items-start justify-center bg-ink/40 p-4 pt-20"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-lg border-brut border-ink bg-surface p-4 shadow-brut"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b-brut-thin border-ink pb-3">
              <Search
                className="h-4 w-4 shrink-0 text-text-muted"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleKeyDown}
                placeholder="Jump to a page, workspace, or staff member…"
                aria-label="Jump to a page, workspace, or staff member"
                className="w-full bg-transparent text-body text-text outline-none placeholder:text-text-muted"
              />
              <button
                type="button"
                aria-label="Close quick jump"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-btn border-brut-thin border-ink hover:bg-surface-tint"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {entries.length === 0 ? (
              <p className="py-6 text-center text-body text-text-muted">
                No matching pages, workspaces, or staff accounts.
              </p>
            ) : (
              <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto">
                {entries.map((entry, index) => {
                  const selected = index === activeIndex;

                  return (
                    <li key={entry.key}>
                      <button
                        type="button"
                        onClick={() => navigateTo(entry.href)}
                        className={
                          selected
                            ? 'flex w-full items-center gap-3 border-brut-thin border-ink bg-mango px-3 py-2 text-left text-on-mango'
                            : 'flex w-full items-center gap-3 border-brut-thin border-transparent px-3 py-2 text-left hover:bg-surface-tint'
                        }
                      >
                        {entry.kind === 'workspace' ? (
                          <Building2
                            className="h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                        ) : entry.kind === 'staff' ? (
                          <Users
                            className="h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <Compass
                            className="h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-body font-extrabold">
                            {entry.label}
                          </p>
                          <p className="truncate text-caption opacity-80">
                            {entry.subtitle}
                          </p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}
