'use client';

/*
 * Global search and quick actions.
 *
 *   Ctrl/Cmd + K, or "/" outside a text field, or the search button.
 *
 * Empty box: create actions and "go to" shortcuts.
 * Typing:    matching shortcuts, plus invoices, quotes and clients found by
 *            the same search the list pages use (server side, so it works
 *            for people with hundreds of documents).
 *
 * Built as an ARIA combobox + listbox on the native <dialog>, which gives
 * focus trapping, Escape and focus restore for free.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Gear,
  MagnifyingGlass,
  Receipt,
  Scroll,
  Users,
} from '@phosphor-icons/react';

import { CREATE_ITEMS, NAV_ITEMS, MONEY_TABS } from '@/components/mobile/navItems';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import { fetchJson } from '@/lib/query';

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  href: string;
  icon: IconType;
}

interface InvoiceHit {
  id: string;
  invoice_number: string;
  client_name?: string | null;
  currency: string;
  total_minor: number;
}

interface QuoteHit {
  id: string;
  quote_number: string;
  client_name?: string | null;
  currency: string;
  net_payable_minor: number;
}

interface ClientHit {
  id: string;
  name: string;
  email?: string | null;
}

interface Page<T> {
  items: T[];
}

const RESULTS_PER_GROUP = 5;

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface PaletteContextValue {
  open: () => void;
}

const PaletteContext = createContext<PaletteContextValue>({ open: () => undefined });

export function useCommandPalette(): PaletteContextValue {
  return useContext(PaletteContext);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setIsOpen((current) => !current);
        return;
      }

      if (
        event.key === '/' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        setIsOpen(true);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const value = useMemo(() => ({ open }), [open]);

  return (
    <PaletteContext.Provider value={value}>
      {children}
      <CommandPalette open={isOpen} onClose={close} />
    </PaletteContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Trigger buttons
// ---------------------------------------------------------------------------

export function SearchButton({
  variant = 'icon',
  collapsed = false,
  bare = false,
  className,
}: {
  variant?: 'icon' | 'field';
  collapsed?: boolean;
  /** Icon only, with no border or shadow: for the phone top bar. */
  bare?: boolean;
  className?: string;
}) {
  const { open } = useCommandPalette();
  const [shortcut, setShortcut] = useState('Ctrl K');

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut('⌘K');
  }, []);

  if (variant === 'icon' || collapsed) {
    return (
      <button
        type="button"
        onClick={open}
        aria-label="Search"
        aria-haspopup="dialog"
        title={collapsed ? `Search (${shortcut})` : undefined}
        className={cn(
          'flex h-11 w-11 shrink-0 items-center justify-center rounded-btn',
          'text-ink',
          bare
            ? 'border border-transparent bg-transparent hover:bg-surface-tint'
            : [
                'border-brut-thin border-ink bg-surface shadow-brut-sm',
                'hover:bg-surface-tint',
                'active:translate-x-[2px] active:translate-y-[2px] active:shadow-none',
              ],
          className,
        )}
      >
        <MagnifyingGlass aria-hidden className="h-5 w-5" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={open}
      aria-haspopup="dialog"
      className={cn(
        'flex min-h-11 w-full items-center gap-2 rounded-btn',
        'border-brut-thin border-ink bg-surface px-3 text-body text-text-soft',
        'hover:bg-surface-tint',
        className,
      )}
    >
      <MagnifyingGlass aria-hidden className="h-[18px] w-[18px] shrink-0" />
      <span className="flex-1 text-left">Search</span>
      <kbd className="rounded-small border-brut-thin border-line px-1.5 text-caption text-text-muted">
        {shortcut}
      </kbd>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

const STATIC_ITEMS: PaletteItem[] = [
  ...CREATE_ITEMS.map((item) => ({
    id: `create:${item.href}`,
    group: 'Create',
    label: item.label,
    href: item.href,
    icon: item.icon as IconType,
  })),
  ...NAV_ITEMS.filter((item) => item.href !== '/invoices').map((item) => ({
    id: `go:${item.href}`,
    group: 'Go to',
    label: item.label,
    href: item.href,
    icon: item.icon as IconType,
  })),
  ...MONEY_TABS.map((tab) => ({
    id: `go:${tab.href}`,
    group: 'Go to',
    label: tab.label,
    href: tab.href,
    icon: Receipt as IconType,
  })),
  {
    id: 'go:/settings',
    group: 'Go to',
    label: 'Settings',
    href: '/settings',
    icon: Gear as IconType,
  },
];

function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [text, setText] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const query = text.trim();
  const debounced = useDebounced(query, 200);
  const searching = open && debounced.length >= 2;
  const encoded = encodeURIComponent(debounced);

  // Open and close the native dialog from the `open` prop.
  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;

    if (open && !element.open) {
      element.showModal();
    } else if (!open && element.open) {
      element.close();
    }

    if (!open) {
      setText('');
      setActiveIndex(0);
    }
  }, [open]);

  const invoices = useQuery({
    queryKey: ['palette', 'invoices', debounced],
    queryFn: ({ signal }) =>
      fetchJson<Page<InvoiceHit>>(
        `/invoices?search=${encoded}&per_page=${RESULTS_PER_GROUP}`,
        { signal },
      ),
    enabled: searching,
    placeholderData: keepPreviousData,
  });

  const quotes = useQuery({
    queryKey: ['palette', 'quotes', debounced],
    queryFn: ({ signal }) =>
      fetchJson<Page<QuoteHit>>(
        `/quotes?search=${encoded}&per_page=${RESULTS_PER_GROUP}`,
        { signal },
      ),
    enabled: searching,
    placeholderData: keepPreviousData,
  });

  const clients = useQuery({
    queryKey: ['palette', 'clients', debounced],
    queryFn: ({ signal }) =>
      fetchJson<ClientHit[]>(`/clients?q=${encoded}`, { signal }),
    enabled: searching,
    placeholderData: keepPreviousData,
  });

  const items = useMemo<PaletteItem[]>(() => {
    const needle = query.toLowerCase();

    const shortcuts = needle
      ? STATIC_ITEMS.filter((item) => item.label.toLowerCase().includes(needle))
      : STATIC_ITEMS;

    const found: PaletteItem[] = [];

    if (searching) {
      (invoices.data?.items ?? []).forEach((invoice) =>
        found.push({
          id: `invoice:${invoice.id}`,
          group: 'Invoices',
          label: invoice.invoice_number,
          hint: [
            invoice.client_name,
            formatMoney(invoice.total_minor, invoice.currency, 'list'),
          ]
            .filter(Boolean)
            .join(' · '),
          href: `/invoices/${invoice.id}`,
          icon: Receipt as IconType,
        }),
      );

      (quotes.data?.items ?? []).forEach((quote) =>
        found.push({
          id: `quote:${quote.id}`,
          group: 'Quotes',
          label: quote.quote_number,
          hint: [
            quote.client_name,
            formatMoney(quote.net_payable_minor, quote.currency, 'list'),
          ]
            .filter(Boolean)
            .join(' · '),
          href: `/quotes/${quote.id}`,
          icon: Scroll as IconType,
        }),
      );

      (Array.isArray(clients.data) ? clients.data : [])
        .slice(0, RESULTS_PER_GROUP)
        .forEach((client) =>
          found.push({
            id: `client:${client.id}`,
            group: 'Clients',
            label: client.name,
            hint: client.email ?? undefined,
            href: `/clients/${client.id}`,
            icon: Users as IconType,
          }),
        );
    }

    // Found documents first when typing, shortcuts first on an empty box.
    return needle ? [...found, ...shortcuts] : shortcuts;
  }, [query, searching, invoices.data, quotes.data, clients.data]);

  const groups = useMemo(() => {
    const order: string[] = [];
    const byGroup = new Map<string, PaletteItem[]>();

    items.forEach((item) => {
      if (!byGroup.has(item.group)) {
        byGroup.set(item.group, []);
        order.push(item.group);
      }
      byGroup.get(item.group)!.push(item);
    });

    return order.map((name) => ({ name, items: byGroup.get(name)! }));
  }, [items]);

  // Keep the highlighted row valid as results change.
  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(items.length - 1, 0)));
  }, [items.length]);

  useEffect(() => {
    setActiveIndex(0);
  }, [debounced]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const choose = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      onClose();
      router.push(item.href);
    },
    [onClose, router],
  );

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => (items.length ? (current + 1) % items.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) =>
        items.length ? (current - 1 + items.length) % items.length : 0,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[activeIndex]);
    }
  }

  const busy =
    searching && (invoices.isFetching || quotes.isFetching || clients.isFetching);
  const failed =
    searching && invoices.isError && quotes.isError && clients.isError;

  let index = -1;

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(event) => {
        // A click on the dialog surface itself is a click on the backdrop.
        if (event.target === dialogRef.current) onClose();
      }}
      aria-label="Search Bagg"
      className={cn(
        'm-auto mt-[8dvh] w-[calc(100%-1.5rem)] max-w-xl p-0 outline-none',
        'overflow-hidden rounded-sheet border-brut border-ink bg-surface text-text shadow-sheet',
        'backdrop:bg-black/60 backdrop:backdrop-blur-sm',
      )}
    >
      <div className="flex items-center gap-2 border-b-2 border-ink px-4">
        <MagnifyingGlass aria-hidden className="h-5 w-5 shrink-0 text-text-soft" />

        <input
          type="text"
          role="combobox"
          aria-label="Search invoices, quotes, clients and actions"
          aria-expanded="true"
          aria-controls="palette-listbox"
          aria-activedescendant={items[activeIndex] ? `palette-opt-${activeIndex}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="Search invoices, quotes, clients…"
          className="h-14 min-w-0 flex-1 bg-transparent text-body-l text-text outline-none placeholder:text-text-muted"
        />

        <kbd className="hidden rounded-small border-brut-thin border-line px-1.5 text-caption text-text-muted sm:block">
          Esc
        </kbd>
      </div>

      <div
        ref={listRef}
        id="palette-listbox"
        role="listbox"
        aria-label="Results"
        className="max-h-[min(60dvh,420px)] overflow-y-auto p-2"
      >
        {groups.map((group) => (
          <div key={group.name} role="group" aria-label={group.name} className="pb-1">
            <p
              aria-hidden="true"
              className="px-3 pb-1 pt-2 text-caption font-extrabold text-text-muted"
            >
              {group.name}
            </p>

            {group.items.map((item) => {
              index += 1;
              const position = index;
              const Icon = item.icon;
              const active = position === activeIndex;

              return (
                <div
                  key={item.id}
                  id={`palette-opt-${position}`}
                  data-index={position}
                  role="option"
                  aria-selected={active}
                  onMouseMove={() => setActiveIndex(position)}
                  onClick={() => choose(item)}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center gap-3 rounded-btn px-3',
                    active ? 'bg-sun text-on-sun' : 'text-text',
                  )}
                >
                  <Icon aria-hidden className="h-5 w-5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-body font-extrabold">
                    {item.label}
                  </span>
                  {item.hint ? (
                    <span
                      className={cn(
                        'min-w-0 max-w-[50%] truncate text-caption',
                        active ? 'text-on-sun' : 'text-text-soft',
                      )}
                    >
                      {item.hint}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}

        {items.length === 0 && !busy ? (
          <p className="px-3 py-8 text-center text-body text-text-soft">
            {failed
              ? 'Search is unavailable right now. Try again in a moment.'
              : `Nothing matches “${query}”.`}
          </p>
        ) : null}
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {busy ? 'Searching' : `${items.length} results`}
      </p>
    </dialog>
  );
}
