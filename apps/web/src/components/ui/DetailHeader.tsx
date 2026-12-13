'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { MoreHorizontal } from 'lucide-react';

import { BackLink } from '@/components/navigation/BackLink';
import { Button, buttonStyles } from '@/components/ui/button';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';

/** One action in the detail header or its overflow menu. */
export interface DetailHeaderAction {
  label: string;
  /**
   * Shorter label for the phone action bar, where space is tight. Defaults to
   * `label`; the desktop action always uses the full one.
   */
  phoneLabel?: string;
  icon?: ReactNode;
  href?: string;
  external?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  danger?: boolean;
  /**
   * Close the menu after the action runs. Leave false for actions whose
   * feedback is shown inside the menu, such as copying a link.
   */
  closeOnSelect?: boolean;
}

/** A titled group of actions in the overflow menu. */
export interface DetailHeaderMenuGroup {
  label: string;
  actions?: DetailHeaderAction[];
  /** Custom content, such as the PDF download control, shown above the actions. */
  content?: ReactNode;
}

export interface DetailHeaderProps {
  backHref: string;
  backLabel: string;
  title: ReactNode;
  eyebrow?: string;
  description?: ReactNode;
  metadata?: ReactNode;
  /** The single dominant action for the current lifecycle state. */
  primaryAction?: DetailHeaderAction;
  /** At most one action that deserves to stay beside the primary action. */
  secondaryAction?: DetailHeaderAction;
  /** Noun used in the accessible labels, such as "invoice". */
  menuLabel: string;
  menuGroups?: DetailHeaderMenuGroup[];
  className?: string;
}

const menuRowClass =
  'flex min-h-10 w-full items-center gap-2 px-3 text-left text-body font-medium transition-colors hover:bg-surface-tint disabled:cursor-not-allowed disabled:opacity-50';

function actionContent(action: DetailHeaderAction, label = action.label) {
  return (
    <>
      {action.icon}
      <span className="truncate">{label}</span>
    </>
  );
}

function ActionControl({
  action,
  label,
  variant,
  zone,
  size,
  fullWidth,
  className,
}: {
  action: DetailHeaderAction;
  label?: string;
  variant: 'primary' | 'outline';
  zone: 'calm' | 'expressive';
  size?: 'md' | 'lg';
  fullWidth?: boolean;
  className?: string;
}) {
  const classes = cn(
    buttonStyles({ variant, zone, size, fullWidth }),
    className,
  );

  if (action.href) {
    const content = actionContent(action, label);

    if (action.external) {
      return (
        <a
          href={action.href}
          target="_blank"
          rel="noopener noreferrer"
          className={classes}
        >
          {content}
        </a>
      );
    }

    return (
      <Link href={action.href} className={classes}>
        {content}
      </Link>
    );
  }

  return (
    <Button
      variant={variant}
      zone={zone}
      size={size}
      fullWidth={fullWidth}
      loading={action.loading}
      disabled={action.disabled}
      onClick={action.onClick}
      className={className}
    >
      {actionContent(action, label)}
    </Button>
  );
}

function MenuRow({
  action,
  onDone,
}: {
  action: DetailHeaderAction;
  onDone: () => void;
}) {
  const classes = cn(menuRowClass, action.danger && 'text-danger');
  const content = actionContent(action);
  const close = action.closeOnSelect !== false;

  if (action.href) {
    if (action.external) {
      return (
        <a
          href={action.href}
          target="_blank"
          rel="noopener noreferrer"
          className={classes}
          onClick={() => close && onDone()}
        >
          {content}
        </a>
      );
    }

    return (
      <Link
        href={action.href}
        className={classes}
        onClick={() => close && onDone()}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={classes}
      disabled={action.disabled}
      onClick={() => {
        action.onClick?.();
        if (close) onDone();
      }}
    >
      {content}
    </button>
  );
}

function MenuBody({
  groups,
  onDone,
}: {
  groups: DetailHeaderMenuGroup[];
  onDone: () => void;
}) {
  return (
    <div className="space-y-2">
      {groups.map((group) => (
        <div
          key={group.label}
          className="space-y-1 border-b border-line-subtle pb-2 last:border-0 last:pb-0"
        >
          <p className="px-3 py-1 text-caption font-bold uppercase tracking-wide text-text-muted">
            {group.label}
          </p>

          {group.content}

          {group.actions?.map((action) => (
            <MenuRow
              key={action.label}
              action={action}
              onDone={onDone}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The one header pattern for document detail pages.
 *
 * Back navigation sits above the identity block. The action area contains at
 * most one primary action, one secondary action and one overflow control. The
 * same overflow groups power the desktop popover and the mobile sheet, so a
 * document never grows a different action list on a different screen size.
 */
export function DetailHeader({
  backHref,
  backLabel,
  title,
  eyebrow,
  description,
  metadata,
  primaryAction,
  secondaryAction,
  menuLabel,
  menuGroups = [],
  className,
}: DetailHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMounted, setMenuMounted] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;

      if (
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const hasMenu = menuGroups.length > 0;
  const hasActions = Boolean(primaryAction || secondaryAction || hasMenu);

  return (
    <div className={cn('space-y-3', className)}>
      <BackLink href={backHref} label={backLabel} className="print:hidden" />

      <header className="flex flex-col gap-4 border-b border-line-subtle pb-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          {eyebrow && (
            <p className="text-caption font-extrabold uppercase tracking-wide text-text-muted">
              {eyebrow}
            </p>
          )}

          <h1 className="flex flex-wrap items-center gap-2.5 text-title-l font-extrabold tracking-tight text-ink">
            {title}
          </h1>

          {description && (
            <div className="max-w-2xl text-body text-text-soft">
              {description}
            </div>
          )}

          {metadata && <div className="pt-1">{metadata}</div>}
        </div>

        {(primaryAction || secondaryAction || hasMenu) && (
          <div className="hidden shrink-0 items-center gap-2 self-start sm:flex print:hidden">
            {primaryAction && (
              <ActionControl
                action={primaryAction}
                variant="primary"
                zone="calm"
              />
            )}

            {secondaryAction && (
              <ActionControl
                action={secondaryAction}
                variant="outline"
                zone="calm"
              />
            )}

            {hasMenu && (
              <div className="relative">
                <button
                  ref={triggerRef}
                  type="button"
                  aria-label={`More ${menuLabel} actions`}
                  aria-expanded={menuOpen}
                  onClick={() => {
                    // Mount the content on first open, then keep it mounted so
                    // controls such as the PDF status are not rebuilt each time.
                    setMenuMounted(true);
                    setMenuOpen((open) => !open);
                  }}
                  className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-btn border-brut-thin border-ink bg-surface px-3 text-text transition-colors hover:bg-surface-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                >
                  <MoreHorizontal aria-hidden className="h-6 w-6" />
                </button>

                {menuMounted && (
                  <div
                    ref={menuRef}
                    hidden={!menuOpen}
                    className="absolute right-0 z-30 mt-2 w-64 border-brut border-ink bg-surface p-2 shadow-brut"
                  >
                    <MenuBody
                      groups={menuGroups}
                      onDone={() => setMenuOpen(false)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      {hasActions && (
        <>
          <div className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t-brut border-ink bg-surface px-4 pt-3 sm:hidden print:hidden">
            <div className="flex items-center gap-3 pb-3">
              {hasMenu && (
                <button
                  type="button"
                  aria-label={`More ${menuLabel} actions`}
                  aria-haspopup="dialog"
                  onClick={() => setSheetOpen(true)}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-btn border-brut border-ink bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                >
                  <MoreHorizontal aria-hidden className="h-5 w-5" />
                </button>
              )}

              {secondaryAction && (
                <ActionControl
                  action={secondaryAction}
                  label={secondaryAction.phoneLabel}
                  variant="outline"
                  zone="calm"
                  size="lg"
                />
              )}

              {primaryAction && (
                <ActionControl
                  action={primaryAction}
                  label={primaryAction.phoneLabel}
                  variant="primary"
                  zone="expressive"
                  size="lg"
                  fullWidth
                />
              )}
            </div>
          </div>

          {hasMenu && (
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetContent title={`More ${menuLabel} actions`}>
                <div className="space-y-1 p-4 pb-8">
                  <h2 className="px-2 pb-2 text-title">More actions</h2>
                  <MenuBody
                    groups={menuGroups}
                    onDone={() => setSheetOpen(false)}
                  />
                </div>
              </SheetContent>
            </Sheet>
          )}
        </>
      )}
    </div>
  );
}
