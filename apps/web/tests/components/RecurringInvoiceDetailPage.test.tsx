import { Suspense } from 'react';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RecurringScheduleDetailPage from '@/app/(app)/recurring-invoices/[id]/page';
import { BreadcrumbProvider } from '@/components/navigation/BreadcrumbContext';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const SCHEDULE = {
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
  end_after_count: null,
  end_date: null,
  issue_mode: 'draft',
  draft_lead_days: 3,
  due_date_offset_days: 7,
  review_reminder_days: 1,
  items: [{ description: 'Design retainer', quantity: 1, unit_price_minor: 15_000_000 }],
  discount_minor: 0,
  tax_rate_percent: 0,
  wht_rate_percent: 0,
  direct_checkout_enabled: true,
  timezone: 'Africa/Lagos',
  status: 'active',
  generated_count: 3,
  created_at: '2026-08-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

const occurrence = (n: number, month: string, status: string) => ({
  invoice_id: `inv-${n}`,
  invoice_number: `INV-00${n}`,
  invoice_status: status,
  period_key: `2026-${month}`,
  period_start: `2026-${month}-01`,
  period_end: `2026-${month}-28`,
  recurring_label: month,
  due_date: `2026-${month}-08`,
  total_minor: 15_000_000,
  currency: 'NGN',
  created_at: `2026-${month}-01T00:00:00Z`,
});

const OCCURRENCES = [occurrence(1, '10', 'paid'), occurrence(2, '11', 'paid'), occurrence(3, '12', 'sent')];

function routes(schedule: Record<string, unknown> = SCHEDULE, extra: FetchRoute[] = []): FetchRoute[] {
  return [
    ...extra,
    { match: /^GET \/api\/recurring-invoices\/rec-1$/, respond: () => schedule },
    { match: 'GET /api/recurring-invoices/rec-1/invoices', respond: () => OCCURRENCES },
    { match: 'GET /api/clients/c-1', respond: () => ({ id: 'c-1', name: 'Adaeze Okafor' }) },
  ];
}

/**
 * React's use() reads a promise that is already marked fulfilled without
 * suspending, which is how Next hands the page its params once they resolve.
 */
function resolvedParams(id: string) {
  const value = { id };
  return Object.assign(Promise.resolve(value), { status: 'fulfilled' as const, value });
}

function renderPage() {
  return render(
    <Providers>
      <BreadcrumbProvider>
        <Suspense fallback={null}>
          <RecurringScheduleDetailPage params={resolvedParams('rec-1')} />
        </Suspense>
      </BreadcrumbProvider>
    </Providers>,
  );
}

beforeEach(() => {
  resetNavigation('/recurring-invoices/rec-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-08T10:00:00'));
});

afterEach(() => vi.useRealTimers());

describe('Recurring invoice detail', () => {
  it('leads with the amount and the next invoice, then what happens next', async () => {
    mockFetch(routes());
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Monthly design retainer' })).toBeTruthy();
    expect(screen.getAllByText('Every month').length).toBeGreaterThan(0);
    expect(screen.getByText('in 24 days')).toBeTruthy();

    const upcoming = within(screen.getByRole('list', { name: 'Upcoming invoices' }));
    expect(upcoming.getByText('Invoice dated 1 Jan 2027')).toBeTruthy();
    expect(upcoming.getByText('Draft appears 29 Dec 2026.')).toBeTruthy();
    expect(upcoming.getByText('Invoice dated 1 Feb 2027')).toBeTruthy();
    expect(upcoming.getByText('Invoice dated 1 Mar 2027')).toBeTruthy();
    expect(upcoming.getByText('Due 8 Jan 2027')).toBeTruthy();
  });

  it('lists generated invoices newest first and separates paid from not yet paid', async () => {
    mockFetch(routes());
    renderPage();

    await screen.findByText('INV-003');

    const rows = screen.getAllByRole('link').filter((l) => /INV-00\d/.test(l.textContent ?? ''));
    expect(rows.map((r) => /INV-00\d/.exec(r.textContent ?? '')?.[0])).toEqual(['INV-003', 'INV-002', 'INV-001']);

    expect(screen.getByLabelText('Invoiced so far').textContent).toMatch(/450,000/);
    expect(screen.getByLabelText('Paid').textContent).toMatch(/300,000/);
    expect(screen.getByLabelText('Not yet paid').textContent).toMatch(/150,000/);
  });

  it('switches how invoices are created and rolls back when the save fails', async () => {
    const fetchMock = mockFetch(
      routes(SCHEDULE, [
        {
          match: 'PATCH /api/recurring-invoices/rec-1',
          respond: () => json({ detail: 'Nope' }, 400),
        },
      ]),
    );
    renderPage();

    const auto = await screen.findByLabelText(/Issue automatically/);
    expect((screen.getByLabelText(/Review first/) as HTMLInputElement).checked).toBe(true);

    fireEvent.click(auto);

    await waitFor(() => expect(screen.getByText('Nope')).toBeTruthy());
    const patch = fetchMock.calls.find((c) => c.method === 'PATCH');
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ issue_mode: 'auto_issue' });
    expect((screen.getByLabelText(/Review first/) as HTMLInputElement).checked).toBe(true);
  });

  it('pauses only after confirmation', async () => {
    const fetchMock = mockFetch(
      routes(SCHEDULE, [{ match: 'POST /api/recurring-invoices/rec-1/pause', respond: () => ({}) }]),
    );
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Pause/ }));
    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: 'Confirm pause' }));
    await waitFor(() =>
      expect(fetchMock.calls.some((c) => c.method === 'POST' && c.url.endsWith('/pause'))).toBe(true),
    );
  });

  it('shows resume instead of the timeline while paused', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'paused' }));
    renderPage();

    expect(await screen.findByRole('button', { name: /Resume/ })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Upcoming invoices' })).toBeNull();
    expect(screen.getByText(/Resuming skips any dates missed/)).toBeTruthy();
  });

  it('is read-only once a schedule has been cancelled', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'cancelled' }));
    renderPage();

    await screen.findByRole('heading', { level: 1, name: 'Monthly design retainer' });
    expect(screen.queryByRole('button', { name: /Pause|Resume|End this schedule/ })).toBeNull();
    expect(screen.queryByLabelText(/Issue automatically/)).toBeNull();
  });
});
