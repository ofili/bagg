'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  CaretDown as CaretDownIcon,
  Plus as PlusIcon,
} from '@phosphor-icons/react';

import { CREATE_MENU_ITEMS } from '@/components/mobile/navItems';
import { buttonStyles } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface CreateMenuProps {
  /** Icon-only trigger, for the collapsed sidebar rail. */
  collapsed?: boolean;
  /** Stretch the trigger to the width of its container. */
  fullWidth?: boolean;
  /** Which edge of the trigger the panel lines up with. */
  align?: 'start' | 'end';
  className?: string;
}

/**
 * "Create new" opens one menu for the four starting points: invoice, quote,
 * recurring schedule and client. Phones keep the bottom bar's "+" instead.
 */
export function CreateMenu({
  collapsed = false,
  fullWidth = false,
  align = 'start',
  className,
}: CreateMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const menuId = useId();

  const close = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  // Escape closes, and a press anywhere else dismisses the menu.
  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        close(true);
      }
    }

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  // Move focus into the menu so it can be driven from the keyboard.
  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  function onTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') {
      // A menu is not a dialog: tabbing out closes it rather than trapping.
      setOpen(false);
      return;
    }

    const items = itemRefs.current.filter(
      (item): item is HTMLAnchorElement => item !== null,
    );

    if (items.length === 0) return;

    const current = items.indexOf(document.activeElement as HTMLAnchorElement);

    if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[current < 0 || current === items.length - 1 ? 0 : current + 1].focus();
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[current <= 0 ? items.length - 1 : current - 1].focus();
    }
  }

  return (
    <div ref={rootRef} className={cn('relative', fullWidth && 'w-full', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={collapsed ? 'Create new' : undefined}
        title={collapsed ? 'Create new' : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          buttonStyles({ variant: 'accent', fullWidth }),
          collapsed && 'gap-0 px-0',
        )}
      >
        <PlusIcon aria-hidden weight="bold" className="h-4 w-4 shrink-0" />

        {!collapsed && (
          <>
            <span>Create new</span>
            <CaretDownIcon
              aria-hidden
              weight="bold"
              className={cn(
                'h-3.5 w-3.5 shrink-0 transition-transform duration-100',
                open && 'rotate-180',
              )}
            />
          </>
        )}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Create new"
          onKeyDown={onMenuKeyDown}
          className={cn(
            'absolute top-[calc(100%+0.5rem)] z-50 w-60',
            'rounded-btn border-brut-thin border-ink bg-surface p-1.5 shadow-menu',
            align === 'start' ? 'left-0' : 'right-0',
          )}
        >
          {CREATE_MENU_ITEMS.map((item, index) => {
            const Icon = item.icon;

            return (
              <Link
                key={item.href}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                href={item.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={cn(
                  'flex min-h-11 items-center gap-3 rounded-small px-2.5',
                  'text-body font-bold text-text',
                  'hover:bg-surface-tint focus:bg-surface-tint focus:outline-none',
                )}
              >
                <Icon aria-hidden className="h-[18px] w-[18px] shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
