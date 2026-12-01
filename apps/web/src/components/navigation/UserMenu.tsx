'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTrigger,
} from '@/components/ui/sheet';
import { HeaderAction } from '@/components/navigation/HeaderAction';
import { cn } from '@/lib/cn';

type Me = {
  user: {
    email: string;
    full_name?: string | null;
    avatar_url?: string | null;
  };
  workspace: {
    business_name?: string | null;
  };
};

const API = '/api';

export function initialsOf(
  name?: string | null,
  email?: string | null,
) {
  const n = (name ?? '').trim();

  if (n) {
    const parts = n.split(/\s+/);
    const first = parts[0]?.[0] ?? '';
    const last =
      parts.length > 1
        ? parts[parts.length - 1]?.[0] ?? ''
        : '';

    const initials = `${first}${last}`.trim();

    if (initials) {
      return initials.toUpperCase();
    }
  }

  const e = (email ?? '').trim();

  if (e) {
    return (e[0] ?? '?').toUpperCase();
  }

  return '?';
}

export function Avatar({
  name,
  email,
  src,
  size = 28,
}: {
  name?: string | null;
  email?: string | null;
  src?: string | null;
  size?: number;
}) {
  if (src) {
    return (
      // Avatars come from arbitrary client-supplied URLs, so next/image would
      // need every host allow-listed in next.config.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className="rounded-full border-brut border-ink object-cover"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full border-brut border-ink bg-mango font-extrabold text-on-mango"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.4,
      }}
    >
      {initialsOf(name, email)}
    </span>
  );
}

export function useMe() {
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    let live = true;

    fetch(`${API}/auth/me`, {
      credentials: 'include',
    })
      .then((response) =>
        response.ok ? response.json() : null,
      )
      .then((data) => {
        if (live) {
          setMe(data);
        }
      })
      .catch(() => {
        // Keep the menu usable if the request fails.
      });

    return () => {
      live = false;
    };
  }, []);

  return me;
}

const itemClass = cn(
  'flex w-full items-center  px-3 py-3',
  'text-left text-body font-semibold text-ink',
  'hover:bg-surface-tint',
  'focus-visible:bg-surface-tint',
);

export function MenuBody({
  me,
  onNavigate,
  includeEngagements = false,
}: {
  me: Me | null;
  onNavigate?: () => void;
  /** Phones only: the tab bar has no Engagements tab, so it is listed here. */
  includeEngagements?: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);

    try {
      await fetch(`${API}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      // Never leave one person's invoices in memory for the next sign-in.
      queryClient.clear();
      router.replace('/login');
      router.refresh();
    }
  }

  const name =
    me?.user.full_name ||
    me?.workspace.business_name ||
    me?.user.email;

  return (
    <div className="flex flex-col gap-1" role="menu">
      <div className="flex items-center gap-3 border-b-2 border-ink px-3 pb-3 pt-1">
        <Avatar
          name={me?.user.full_name}
          email={me?.user.email}
          src={me?.user.avatar_url}
          size={44}
        />

        <div className="min-w-0">
          <p className="truncate font-extrabold text-ink">
            {name ?? 'Your account'}
          </p>

          <p className="truncate text-body text-text-muted">
            {me?.user.email}
          </p>
        </div>
      </div>

      {includeEngagements ? (
        <>
          <Link
            href="/engagements"
            role="menuitem"
            className={itemClass}
            onClick={onNavigate}
          >
            Engagements
          </Link>

          <div className="my-1 border-t-2 border-ink" />
        </>
      ) : null}

      <Link
        href="/profile"
        role="menuitem"
        className={itemClass}
        onClick={onNavigate}
      >
        Profile
      </Link>

      <Link
        href="/settings"
        role="menuitem"
        className={itemClass}
        onClick={onNavigate}
      >
        Workspace settings
      </Link>

      <Link
        href="/settings#plan"
        role="menuitem"
        className={itemClass}
        onClick={onNavigate}
      >
        Plan and billing
      </Link>

      <div className="my-1 border-t-2 border-ink" />

      <button
        type="button"
        role="menuitem"
        className={cn(itemClass, 'text-danger')}
        onClick={logout}
        disabled={busy}
      >
        {busy ? 'Logging out…' : 'Log out'}
      </button>
    </div>
  );
}

export function UserMenu() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const onDown = (event: MouseEvent) => {
      if (
        wrap.current &&
        !wrap.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const avatar = (
    <Avatar
      name={me?.user.full_name}
      email={me?.user.email}
      src={me?.user.avatar_url}
      size={28}
    />
  );

  return (
    <>
      {/* Mobile account menu */}
      <div className="sm:hidden">
        <Sheet>
          <SheetTrigger asChild>
            <HeaderAction aria-label="Account menu">
              {avatar}
            </HeaderAction>
          </SheetTrigger>

          <SheetContent title="Account">
            <SheetClose asChild>
              <div>
                <MenuBody me={me} />
              </div>
            </SheetClose>
          </SheetContent>
        </Sheet>
      </div>

      {/* Desktop account menu */}
      <div
        ref={wrap}
        className="relative hidden sm:block"
      >
        <HeaderAction
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {avatar}
        </HeaderAction>

        {open && (
          <div className="absolute right-0 top-full z-50 mt-2 w-72  border-brut border-ink bg-surface p-2 shadow-brut-sm">
            <MenuBody
              me={me}
              onNavigate={() => setOpen(false)}
            />
          </div>
        )}
      </div>
    </>
  );
}
