import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ContactsPage from '@/app/(app)/clients/contacts/page';
import InvoicesPage from '@/app/(app)/invoices/page';
import QuotesPage from '@/app/(app)/quotes/page';
import ReceiptsPage from '@/app/(app)/receipts/page';

import { mockFetch, type FetchRoute } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const page = (items: object[]) => ({ items, total: items.length, page: 1, per_page: 20, total_pages: 1 });

const INVOICE = {
  id: 'inv-1',
  invoice_number: 'INV-0042',
  client_id: 'c-1',
  client_name: 'Adaeze Okafor',
  currency: 'NGN',
  total_minor: 15_000_000,
  amount_paid_minor: 5_000_000,
  remaining_minor: 10_000_000,
  issue_date: '2026-12-01',
  due_date: '2026-12-08',
  status: 'sent',
  sequence_number: 42,
};

const QUOTE = {
  id: 'q-1',
  quote_number: 'QUO-0007',
  client_id: 'c-1',
  client_name: 'Adaeze Okafor',
  currency: 'NGN',
  total_minor: 9_000_000,
  issue_date: '2026-12-01',
  expires_at: '2026-12-31',
  status: 'sent',
  sequence_number: 7,
};

const RECEIPT = {
  id: 'r-1',
  receipt_number: 'RCT-0003',
  invoice_id: 'inv-1',
  invoice_number: 'INV-0042',
  client_id: 'c-1',
  client_name: 'Adaeze Okafor',
  currency: 'NGN',
  amount_paid_minor: 5_000_000,
  balance_remaining_minor: 10_000_000,
  payment_date: '2026-12-03',
  payment_method: 'bank_transfer',
  is_verified: true,
  verification_code: 'abc',
  created_at: '2026-12-03T00:00:00Z',
};

const CONTACT = {
  id: 'ct-1',
  workspace_id: 'w-1',
  client_id: 'c-1',
  client_name: 'Adaeze Studio',
  name: 'Tunde Bello',
  job_title: 'Finance lead',
  email: 'tunde@studio.co',
  is_primary: true,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

const list = (path: string, items: object[]): FetchRoute => ({
  match: new RegExp(`^GET /api${path}\\?`),
  respond: () => page(items),
});

const wrap = (node: React.ReactNode) => render(<Providers>{node}</Providers>);
const firstRow = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('row')[1];

beforeEach(() => resetNavigation('/'));

describe('Invoices table', () => {
  it('shows the invoice number, not the balance, and links it to the invoice', async () => {
    mockFetch([list('/invoices', [INVOICE])]);
    wrap(<InvoicesPage />);

    const table = await screen.findByRole('table', { name: 'Invoices table' });
    const link = within(table).getByRole('link', { name: 'INV-0042' });
    expect(link.getAttribute('href')).toBe('/invoices/inv-1');

    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(headers[0]).toBe('Invoice');
    const firstCell = within(firstRow('Invoices table')).getAllByRole('cell')[0];
    expect(firstCell.textContent).toBe('INV-0042');
  });

  it('names the row so it is not announced as "Open record"', async () => {
    mockFetch([list('/invoices', [INVOICE])]);
    wrap(<InvoicesPage />);
    await screen.findByRole('table', { name: 'Invoices table' });

    expect(firstRow('Invoices table')).toHaveAccessibleName('Open INV-0042');
  });
});

describe('Quotes table', () => {
  it('keeps its existing link in the number cell and names the row', async () => {
    mockFetch([list('/quotes', [QUOTE])]);
    wrap(<QuotesPage />);

    const table = await screen.findByRole('table', { name: 'Quotes table' });
    // One link, not a link nested in a link.
    const links = within(within(table).getAllByRole('row')[1]).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/quotes/q-1']);
    expect(firstRow('Quotes table')).toHaveAccessibleName('Open QUO-0007');
  });
});

describe('Receipts table', () => {
  it('keeps its links and names the row', async () => {
    mockFetch([list('/receipts', [RECEIPT])]);
    wrap(<ReceiptsPage />);

    const table = await screen.findByRole('table', { name: 'Receipts table' });
    expect(within(table).getByRole('link', { name: 'RCT-0003' }).getAttribute('href')).toBe('/receipts/r-1');
    expect(within(table).getByRole('link', { name: 'INV-0042' }).getAttribute('href')).toBe('/invoices/inv-1');
    expect(firstRow('Receipts table')).toHaveAccessibleName('Open RCT-0003');
  });
});

describe('Contacts table', () => {
  it('makes the contact name a link to edit them, and names the row', async () => {
    mockFetch([
      { match: 'GET /api/clients/contacts', respond: () => [CONTACT] },
      { match: 'GET /api/clients', respond: () => [{ id: 'c-1', name: 'Adaeze Studio' }] },
    ]);
    wrap(<ContactsPage />);

    const table = await screen.findByRole('table', { name: 'Contacts table' });
    const link = within(table).getByRole('link', { name: /Tunde Bello/ });
    expect(link.getAttribute('href')).toBe('/clients/contacts/ct-1/edit');
    expect(firstRow('Contacts table')).toHaveAccessibleName('Edit Tunde Bello');
  });
});
