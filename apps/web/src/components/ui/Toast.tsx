'use client';

/*
 * Toasts: short confirmations that survive a route change.
 *
 * Use for "it worked" moments and the obvious next step:
 *
 *   const { toast } = useToast();
 *   toast({
 *     tone: 'success',
 *     title: 'Invoice issued',
 *     action: { label: 'Send to client', onClick: openDelivery },
 *   });
 *
 * - Mounted once in (app)/layout.tsx, so a toast raised just before a
 *   router.push() is still visible on the next screen.
 * - Phones: top of the screen, so it never sits on the tab bar or the
 *   sticky action bars at the bottom. Tablet and desktop: bottom right.
 * - Timer pauses while the pointer is over a toast or focus is inside it.
 * - Errors use role="alert" and stay longer. Validation errors that belong
 *   next to a form field should stay inline; do not move them here.
 * - Sisi appears here because these are in-app feedback moments. She stays
 *   off the client payment page, which is outside this provider.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';

import { BagCharacter, type BagMood } from '@/components/brand';
import { cn } from '@/lib/cn';

export type ToastTone = 'success' | 'error' | 'info';

export type ToastAction =
  | { label: string; onClick: () => void; href?: never }
  | { label: string; href: string; onClick?: never };

export interface ToastOptions {
  tone?: ToastTone;
  title: string;
  description?: string;
  action?: ToastAction;
  /** Milliseconds. 0 keeps the toast until it is dismissed. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (options: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const MAX_VISIBLE = 3;

const NOOP_CONTEXT: ToastContextValue = {
  toast: () => 0,
  dismiss: () => undefined,
};

const ToastContext = createContext<ToastContextValue>(NOOP_CONTEXT);

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

function defaultDuration(options: ToastOptions): number {
  if (options.duration !== undefined) return options.duration;
  if (options.tone === 'error') return 8000;
  if (options.action) return 8000;
  return 4500;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback((options: ToastOptions) => {
    const id = nextId.current++;
    const item: ToastItem = { ...options, id, tone: options.tone ?? 'success' };

    setItems((current) => [...current, item].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}

      <div
        aria-live="polite"
        aria-atomic="false"
        className={cn(
          'pointer-events-none fixed inset-x-0 z-[70] flex flex-col gap-2 px-4',
          'top-[calc(env(safe-area-inset-top)+4rem)] items-center',
          'sm:inset-x-auto sm:bottom-6 sm:right-6 sm:top-auto sm:items-end sm:px-0',
        )}
      >
        {items.map((item) => (
          <ToastCard key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const MOODS: Record<ToastTone, BagMood> = {
  success: 'celebrating',
  error: 'worried',
  info: 'thinking',
};

const ACTION_CLASS =
  'mt-1 inline-flex min-h-9 items-center text-body font-extrabold text-link underline underline-offset-4 hover:no-underline';

const STRIPS: Record<ToastTone, string> = {
  success: 'bg-leaf',
  error: 'bg-danger',
  info: 'bg-sun',
};

function ToastCard({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: number) => void;
}) {
  const [paused, setPaused] = useState(false);
  const duration = defaultDuration(item);

  useEffect(() => {
    if (paused || duration === 0) return;

    const timer = setTimeout(() => onDismiss(item.id), duration);
    return () => clearTimeout(timer);
  }, [paused, duration, item.id, onDismiss]);

  const action = item.action;

  return (
    <div
      role={item.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        'bagg-toast pointer-events-auto relative flex w-full max-w-sm items-start gap-3',
        'overflow-hidden rounded-card border-brut border-ink bg-surface',
        'py-3 pl-5 pr-3 shadow-brut',
      )}
    >
      <span
        aria-hidden="true"
        className={cn('absolute inset-y-0 left-0 w-2', STRIPS[item.tone])}
      />

      <BagCharacter mood={MOODS[item.tone]} size={36} decorative />

      <div className="min-w-0 flex-1">
        <p className="text-body font-extrabold text-text">{item.title}</p>

        {item.description ? (
          <p className="mt-0.5 text-caption text-text-soft">
            {item.description}
          </p>
        ) : null}

        {action?.href ? (
          <Link
            href={action.href}
            onClick={() => onDismiss(item.id)}
            className={ACTION_CLASS}
          >
            {action.label}
          </Link>
        ) : action?.onClick ? (
          <button
            type="button"
            onClick={() => {
              onDismiss(item.id);
              action.onClick?.();
            }}
            className={ACTION_CLASS}
          >
            {action.label}
          </button>
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        aria-label="Dismiss notification"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-btn text-text-soft hover:bg-surface-tint"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}
