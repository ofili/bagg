import {
  AddressBook,
  ArrowsClockwise,
  Briefcase,
  House,
  Receipt,
  Scroll,
  UserPlus,
  Users,
} from '@phosphor-icons/react';

/*
 * Four places, not seven.
 *
 * "Money" is one destination with four views (invoices, quotes, receipts,
 * recurring), switched with <DocTabs /> at the top of each list page. Phones
 * already worked this way; the tablet rail and desktop sidebar now match,
 * so the app has one mental model on every screen size.
 */
export const MONEY_TABS = [
  { label: 'Invoices', href: '/invoices' },
  { label: 'Quotes', href: '/quotes' },
  { label: 'Receipts', href: '/receipts' },
  { label: 'Recurring', href: '/recurring-invoices' },
] as const;

export const NAV_ITEMS = [
  {
    label: 'Home',
    href: '/dashboard',
    match: ['/dashboard'],
    icon: House,
  },
  {
    label: 'Money',
    href: '/invoices',
    match: MONEY_TABS.map((tab) => tab.href),
    icon: Receipt,
  },
  {
    label: 'Engagements',
    href: '/engagements',
    match: ['/engagements'],
    icon: Briefcase,
  },
  {
    label: 'Clients',
    href: '/clients',
    match: ['/clients'],
    icon: Users,
  },
] as const;

/** One list of "create" actions for the + sheet, the palette and shortcuts. */
export const CREATE_ITEMS = [
  { label: 'New invoice', href: '/invoices/new', icon: Receipt },
  { label: 'New quote', href: '/quotes/new', icon: Scroll },
  { label: 'New recurring schedule', href: '/recurring-invoices/new', icon: ArrowsClockwise },
  { label: 'Add client', href: '/clients/new', icon: UserPlus },
  { label: 'Add contact', href: '/clients/contacts/new', icon: AddressBook },
] as const;

/**
 * The "Create new" menu on desktop: documents and clients, but not contacts.
 * Contacts belong to the Clients section, where their person is already known.
 */
export const CREATE_MENU_ITEMS = CREATE_ITEMS.filter(
  (item) => item.href !== '/clients/contacts/new',
);

export function matchesPath(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
