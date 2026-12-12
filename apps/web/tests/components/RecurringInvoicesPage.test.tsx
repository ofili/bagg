import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RecurringInvoicesPage, { type RecurringSchedule } from '@/app/(app)/recurring-invoices/page';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const schedule = (over: Partial<RecurringSchedule>): RecurringSchedule => ({
  id: 'rec-1',
  workspace_id: 'w-1',
  client_id: 'c-1',
  name: 'Monthly design retainer',
  currency: 'NGN',
  frequency: 'monthly',
  interval: 1,
  start_date: '2026-08-01',
  next_run_date: '2027-01-01',
  anchor_day: 1,
  anchor_month: 8,
  end_rule: 'never',
  issue_mode: 'draft',
  draft_lead_days: 3,
  due_date_offset_days: 7,
  review_reminder_days: 1,
  items: [{ description: 'Retainer', quantity: 1, unit_price_minor: 15_000_000 }],
  discount_minor: 0,
  tax_rate_percent: 0,
  wht_rate_percent: 0,
  direct_checkout_enabled: true,
  timezone: 'Africa/Lagos',
  status: 'active',
  generated_count: 3,
  created_at: '2026-08-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...over,
});

const SCHEDULES = [
  schedule({ id: 'paused', name: 'Hosting', client_id: 'c-2', status: 'paused', next_run_date: '2026-12-15' }),
  schedule({ id: 'later', name: 'Quarterly audit', frequency: 'quarterly', next_run_date: '2027-03-01', items: [{ description: 'Audit', quantity: 1, unit_price_minor: 40_000_000 }] }),
  schedule({ id: 'sooner', name: 'Monthly design retainer', next_run_date: '2027-01-01' }),
];

function routes(items: RecurringSchedule[] = SCHEDULES, total = items.length, extra: FetchRoute[] = []): FetchRoute[] {
  return [
    ...extra,
    { match: /^GET \/api\/recurring-invoices\?/, respond: () => ({ items, total, limit: 50, offset: 0 }) },
    { match: 'GET /api/clients', respond: () => [{ id: 'c-1', name: 'Adaeze Okafor' }, { id: 'c-2', name: 'Tunde Bello' }] },
  ];
}

const renderPage = () => render(<Providers><RecurringInvoicesPage /></Providers>);
const table = () => screen.getByRole('table', { name: 'Recurring invoice schedules' });
const dataRows = () => within(table()).getAllByRole('row').slice(1);

beforeEach(() => resetNavigation('/recurring-invoices'));
afterEach(() => vi.restoreAllMocks());

describe('Recurring invoices list', () => {
  it('is a table that answers what bills next: active schedules first, soonest first', async () => {
    mockFetch(routes());
    renderPage();

    await screen.findByRole('table', { name: 'Recurring invoice schedules' });
    expect(within(table()).getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual([
      'Schedule',
      'Repeats',
      'Next invoice',
      'Per invoice',
      'Status',
    ]);
    expect(dataRows().map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual([
      'Monthly design retainerAdaeze Okafor',
      'Quarterly auditAdaeze Okafor',
      'HostingTunde Bello',
    ]);
  });

  it('shows how often, when next, how much and the status of each schedule', async () => {
    mockFetch(routes());
    renderPage();

    await screen.findByRole('table', { name: 'Recurring invoice schedules' });
    const [first, second, paused] = dataRows().map((row) => within(row).getAllByRole('cell'));
    expect(first[1].textContent).toBe('Every month');
    expect(first[2].textContent).toBe('1 Jan 2027');
    expect(first[3].textContent).toMatch(/150,000/);
    expect(first[4].textContent).toBe('active');
    expect(second[1].textContent).toBe('Every quarter');
    expect(second[3].textContent).toMatch(/400,000/);
    // A paused schedule has no next invoice to show.
    expect(paused[2].textContent).toBe('—');
    expect(paused[4].textContent).toBe('paused');
  });

  it('names each schedule with a real link and a row label that tells rows apart', async () => {
    mockFetch(routes());
    renderPage();

    await screen.findByRole('table', { name: 'Recurring invoice schedules' });
    const link = within(table()).getByRole('link', { name: /Monthly design retainer/ });
    expect(link.getAttribute('href')).toBe('/recurring-invoices/sooner');
    expect(dataRows()[0]).toHaveAccessibleName('Open Monthly design retainer');
  });

  it('sorts by a column and reverses on the second click', async () => {
    mockFetch(routes());
    renderPage();
    await screen.findByRole('table', { name: 'Recurring invoice schedules' });

    const names = () => dataRows().map((row) => within(row).getAllByRole('cell')[0].textContent?.split('Adaeze')[0].split('Tunde')[0]);

    fireEvent.click(within(table()).getByRole('button', { name: /Sort by Schedule/ }));
    expect(names()).toEqual(['Hosting', 'Monthly design retainer', 'Quarterly audit']);

    fireEvent.click(within(table()).getByRole('button', { name: /Sort by Schedule/ }));
    expect(names()).toEqual(['Quarterly audit', 'Monthly design retainer', 'Hosting']);

    fireEvent.click(within(table()).getByRole('button', { name: /Sort by Per invoice/ }));
    expect(names()).toEqual(['Hosting', 'Monthly design retainer', 'Quarterly audit']);
  });

  it('keeps schedules with no next invoice last when sorting by next invoice', async () => {
    mockFetch(routes());
    renderPage();
    await screen.findByRole('table', { name: 'Recurring invoice schedules' });

    const button = () => within(table()).getByRole('button', { name: /Sort by Next invoice/ });
    fireEvent.click(button());
    fireEvent.click(button());

    const statuses = dataRows().map((row) => within(row).getAllByRole('cell')[4].textContent);
    expect(statuses[statuses.length - 1]).toBe('paused');
  });

  it('asks the API for a status when a filter is chosen', async () => {
    const fetchMock = mockFetch(routes());
    renderPage();
    await screen.findByRole('table', { name: 'Recurring invoice schedules' });

    fireEvent.click(screen.getByRole('button', { name: 'Paused' }));

    await waitFor(() =>
      expect(fetchMock.calls.some((c) => c.url.includes('status=paused'))).toBe(true),
    );
  });

  it('says when a filter has no schedules, and invites the first one when there are none at all', async () => {
    mockFetch(routes([]));
    renderPage();
    expect(await screen.findByText('No recurring schedules yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Create first schedule/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Paused' }));
    expect(await screen.findByText('No paused schedules.')).toBeTruthy();
  });

  it('says so instead of silently dropping schedules beyond the first page', async () => {
    mockFetch(routes(SCHEDULES, 120));
    renderPage();

    expect(await screen.findByText(/Showing the first 3 of 120 schedules/)).toBeTruthy();
  });

  it('shows a retryable error in place of the table', async () => {
    mockFetch([{ match: /^GET \/api\/recurring-invoices\?/, respond: () => json({}, 500) }, { match: 'GET /api/clients', respond: () => [] }]);
    renderPage();

    expect(await screen.findByText('Failed to load recurring invoice schedules')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('gives phones a card per schedule with the same facts', async () => {
    mockFetch(routes());
    renderPage();
    await screen.findByRole('table', { name: 'Recurring invoice schedules' });

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByRole('link', { name: /Monthly design retainer/ }).getAttribute('href')).toBe(
      '/recurring-invoices/sooner',
    );
    expect(items[0].textContent).toContain('Adaeze Okafor');
    expect(items[0].textContent).toContain('Every month');
    expect(items[0].textContent).toContain('Next 1 Jan 2027');
    expect(items[0].textContent).toContain('active');
    // A paused schedule has no next invoice, so that line is left out for it.
    expect(items[2].textContent).not.toContain('Next ');
  });
});
