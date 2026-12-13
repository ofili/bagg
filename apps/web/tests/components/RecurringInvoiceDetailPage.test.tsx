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

function routes(
  schedule: Record<string, unknown> = SCHEDULE,
  extra: FetchRoute[] = [],
  occurrences: object = OCCURRENCES,
): FetchRoute[] {
  return [
    ...extra,
    { match: /^GET \/api\/recurring-invoices\/rec-1$/, respond: () => schedule },
    { match: 'GET /api/recurring-invoices/rec-1/invoices', respond: () => occurrences },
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

    const summary = screen.getByRole('group', { name: 'Money so far' });
    expect(within(summary).getByText('Invoiced so far')).toBeTruthy();
    expect(within(summary).getByText(/450,000/)).toBeTruthy();
    expect(within(summary).getByText(/300,000/)).toBeTruthy();
    expect(within(summary).getByText(/150,000/)).toBeTruthy();
    expect(
      within(summary).getByRole('progressbar', {
        name: 'Share of the invoiced amount that is paid',
      }),
    ).toHaveAttribute('aria-valuenow', '66');
  });

  it('asks for a full page of invoices and hides the money summary when the list is only part of the history', async () => {
    const fetchMock = mockFetch(
      routes(SCHEDULE, [], { items: OCCURRENCES, total: 140, limit: 100, offset: 0 }),
    );
    renderPage();

    await screen.findByText('INV-003');

    expect(fetchMock.calls.some((c) => c.url === '/api/recurring-invoices/rec-1/invoices?limit=100')).toBe(true);
    expect(screen.getByText('Latest 3 of 140')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Money so far' })).toBeNull();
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

    fireEvent.click((await screen.findAllByRole('button', { name: /Pause/ }))[0]);
    expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: 'Confirm pause' }));
    await waitFor(() =>
      expect(fetchMock.calls.some((c) => c.method === 'POST' && c.url.endsWith('/pause'))).toBe(true),
    );
  });

  it('shows resume instead of the timeline while paused', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'paused', pause_reason: 'user', paused_at: '2026-12-02T09:00:00Z' }));
    renderPage();

    expect(
      (await screen.findAllByRole('button', { name: /Resume/ }))[0],
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Upcoming invoices' })).toBeNull();
    expect(screen.getByText('Paused since 2 Dec 2026')).toBeTruthy();
    expect(screen.queryByText(/Paused by Bagg/)).toBeNull();
  });

  it('tells you what resuming will do, including the dates it skips', async () => {
    mockFetch(
      routes({
        ...SCHEDULE,
        status: 'paused',
        pause_reason: 'user',
        paused_at: '2026-11-20T09:00:00Z',
        next_run_date: '2026-12-01',
      }),
    );
    renderPage();

    expect(await screen.findByText('When you resume')).toBeTruthy();
    expect(screen.getByText('1 Jan 2027')).toBeTruthy();
    expect(screen.getByText('Skipped, not billed late: 1 Dec 2026.')).toBeTruthy();
  });

  it('says nothing was missed when no date has passed', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'paused', pause_reason: 'user' }));
    renderPage();

    expect(await screen.findByText('Nothing has been missed while it was paused.')).toBeTruthy();
  });

  it('explains a pause by Bagg for an overdue invoice, links to it, and warns before resuming', async () => {
    mockFetch(
      routes({
        ...SCHEDULE,
        status: 'paused',
        pause_reason: 'previous_invoice_overdue',
        pause_if_previous_overdue_days: 14,
        paused_at: '2026-11-28T09:00:00Z',
      }),
    );
    renderPage();

    expect(await screen.findByText('Bagg paused this on 28 Nov 2026')).toBeTruthy();
    expect(screen.getByText(/was still unpaid past your 14 day rule/)).toBeTruthy();
    expect(screen.getByText('Paused by Bagg')).toBeTruthy();

    // The newest invoice is the one the rule looks at.
    const link = screen.getByRole('link', { name: 'View INV-003' });
    expect(link.getAttribute('href')).toBe('/invoices/inv-3');

    const warning = 'If INV-003 is still unpaid, Bagg pauses this schedule again the next time it checks.';
    expect(screen.getAllByText(warning).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: /Resume/ })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(warning)).toBeTruthy();
  });

  it('does not offer to resume a schedule whose client no longer exists', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'paused', pause_reason: 'client_missing' }));
    renderPage();

    expect(await screen.findByText(/The client for this schedule no longer exists/)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Resume/ })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'End this schedule' })).toBeTruthy();
  });

  it('stays neutral when an older pause has no recorded reason', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'paused', pause_reason: null }));
    renderPage();

    expect(
      (await screen.findAllByRole('button', { name: /Resume/ }))[0],
    ).toBeTruthy();
    expect(screen.queryByText(/Bagg paused this/)).toBeNull();
    expect(screen.queryByText('Paused by Bagg')).toBeNull();
  });

  describe('resume preview from the API', () => {
    const PAUSED = {
      ...SCHEDULE,
      status: 'paused',
      pause_reason: 'previous_invoice_overdue',
      pause_if_previous_overdue_days: 14,
    };
    const preview = (over: Record<string, unknown> = {}) => ({
      next_run_date: '2027-01-01',
      skipped_count: 0,
      skipped_dates: [],
      ends_on_resume: false,
      will_pause_again: false,
      previous_invoice: null,
      client_missing: false,
      ...over,
    });
    const previewRoute = (body: object): FetchRoute => ({
      match: 'GET /api/recurring-invoices/rec-1/resume-preview',
      respond: () => body,
    });

    it('explains why a schedule that would be paused again cannot resume yet', async () => {
      mockFetch(
        routes(PAUSED, [
          previewRoute(
            preview({
              will_pause_again: true,
              previous_invoice: {
                invoice_id: 'inv-3',
                invoice_number: 'INV-003',
                due_date: '2026-11-08',
                days_overdue: 30,
              },
            }),
          ),
        ]),
      );
      renderPage();

      expect(await screen.findByText('Why it cannot resume yet')).toBeTruthy();
      expect(screen.getByText(/INV-003, due 8 Nov 2026, is 30 days overdue, past your 14 day rule/)).toBeTruthy();
      expect(screen.getByText(/Bagg would pause this schedule again straight away/)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Open INV-003' }).getAttribute('href')).toBe('/invoices/inv-3');
      expect(screen.queryAllByRole('button', { name: /Resume/ })).toHaveLength(0);
      expect(screen.queryByText('When you resume')).toBeNull();
    });

    it('uses the API dates when resuming would stick', async () => {
      mockFetch(
        routes(PAUSED, [
          previewRoute(
            preview({ next_run_date: '2027-02-01', skipped_count: 2, skipped_dates: ['2026-12-01', '2027-01-01'] }),
          ),
        ]),
      );
      renderPage();

      expect(await screen.findByText('When you resume')).toBeTruthy();
      expect(screen.getByText('1 Feb 2027')).toBeTruthy();
      expect(screen.getByText('Skipped, not billed late: 1 Dec 2026, 1 Jan 2027.')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /Resume/ })[0]).toBeTruthy();
      expect(screen.queryByText(/pauses this schedule again the next time it checks/)).toBeNull();
    });

    it('does not offer resume when the API says the client is gone, even with no recorded reason', async () => {
      mockFetch(
        routes({ ...SCHEDULE, status: 'paused', pause_reason: null }, [previewRoute(preview({ client_missing: true }))]),
      );
      renderPage();

      expect(await screen.findByText(/The client for this schedule no longer exists/)).toBeTruthy();
      expect(screen.queryAllByRole('button', { name: /Resume/ })).toHaveLength(0);
    });
  });

  describe('needs attention, as worked out by the API', () => {
    const item = (over: Record<string, unknown>) => ({
      kind: 'generation_late',
      since: null,
      expected_date: null,
      days_late: null,
      invoice_id: null,
      ...over,
    });
    const attentionRoute = (items: object[]): FetchRoute => ({
      match: 'GET /api/recurring-invoices/rec-1/attention',
      respond: () => ({ items }),
    });

    it('shows nothing extra when all is well', async () => {
      mockFetch(routes(SCHEDULE, [attentionRoute([])]));
      renderPage();

      await screen.findByRole('heading', { level: 1, name: 'Monthly design retainer' });
      expect(screen.queryByText('Needs attention')).toBeNull();
    });

    it('flags an auto-issue draft that was not issued and offers the two ways out', async () => {
      const fetchMock = mockFetch(
        routes({ ...SCHEDULE, issue_mode: 'auto_issue' }, [
          attentionRoute([
            item({ kind: 'auto_issue_failed', since: '2026-12-01', expected_date: '2026-12-01', invoice_id: 'inv-9' }),
          ]),
          { match: 'PATCH /api/recurring-invoices/rec-1', respond: () => ({ ...SCHEDULE, issue_mode: 'draft' }) },
        ]),
      );
      renderPage();

      expect(await screen.findByText('The 1 Dec 2026 invoice was not issued')).toBeTruthy();
      expect(screen.getByText('Needs attention')).toBeTruthy();
      expect(screen.getByText(/Auto-issue only runs on the invoice date/)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Review and issue it' }).getAttribute('href')).toBe('/invoices/inv-9');

      fireEvent.click(screen.getByRole('button', { name: 'Switch to Review first' }));
      await waitFor(() => expect(fetchMock.calls.some((c) => c.method === 'PATCH')).toBe(true));
      expect(JSON.parse(String(fetchMock.calls.find((c) => c.method === 'PATCH')?.init?.body))).toEqual({
        issue_mode: 'draft',
      });
    });

    it('says Bagg is still trying when the invoice date has not passed yet', async () => {
      mockFetch(
        routes({ ...SCHEDULE, issue_mode: 'auto_issue' }, [
          attentionRoute([item({ kind: 'auto_issue_failed', expected_date: '2026-12-08', invoice_id: 'inv-9' })]),
        ]),
      );
      renderPage();

      expect(await screen.findByText(/Bagg keeps trying until the end of that day/)).toBeTruthy();
    });

    it('flags a late run and lets you create the invoice from the banner', async () => {
      mockFetch(
        routes(SCHEDULE, [
          attentionRoute([
            item({ kind: 'generation_late', since: '2026-11-28', expected_date: '2026-12-01', days_late: 10 }),
          ]),
        ]),
      );
      renderPage();

      expect(await screen.findByText('The 1 Dec 2026 invoice has not been created')).toBeTruthy();
      expect(screen.getByText(/Bagg should have created it on 28 Nov 2026, 10 days ago/)).toBeTruthy();

      // The header action (desktop and short phone labels) and the banner
      // action open the same confirmation.
      const buttons = screen.getAllByRole('button', {
        name: /Create( next invoice)? now/,
      });
      expect(buttons).toHaveLength(3);
      fireEvent.click(buttons[2]);
      expect(await screen.findByText('Create the next invoice now?')).toBeTruthy();
    });

    it('flags a generation that keeps failing', async () => {
      mockFetch(
        routes(SCHEDULE, [
          attentionRoute([item({ kind: 'generation_failed', since: '2026-12-05', expected_date: '2026-12-01' })]),
        ]),
      );
      renderPage();

      expect(await screen.findByText('Bagg could not create the 1 Dec 2026 invoice')).toBeTruthy();
      expect(screen.getByText(/It hit an error on 5 Dec 2026 and keeps trying/)).toBeTruthy();
    });

    it('explains a plan that no longer includes recurring invoices', async () => {
      mockFetch(routes(SCHEDULE, [attentionRoute([item({ kind: 'plan_blocked' })])]));
      renderPage();

      expect(await screen.findByText('Your plan no longer includes recurring invoices')).toBeTruthy();
      expect(screen.getByText(/Nothing is lost/)).toBeTruthy();
    });

    it('still renders when the attention check cannot be loaded', async () => {
      mockFetch(
        routes(SCHEDULE, [{ match: 'GET /api/recurring-invoices/rec-1/attention', respond: () => json({}, 500) }]),
      );
      renderPage();

      expect(await screen.findByRole('heading', { level: 1, name: 'Monthly design retainer' })).toBeTruthy();
      expect(screen.queryByText('Needs attention')).toBeNull();
    });
  });

  describe('overdue rule', () => {
    const PATCH = 'PATCH /api/recurring-invoices/rec-1';
    const patchBody = (fetchMock: ReturnType<typeof mockFetch>) =>
      JSON.parse(String(fetchMock.calls.find((c) => c.method === 'PATCH')?.init?.body));

    it('shows the rule, or that there is none', async () => {
      mockFetch(routes({ ...SCHEDULE, pause_if_previous_overdue_days: null }));
      const { unmount } = renderPage();
      expect(await screen.findByText('Pause if overdue')).toBeTruthy();
      expect(screen.getByText('Never')).toBeTruthy();
      unmount();

      mockFetch(routes({ ...SCHEDULE, pause_if_previous_overdue_days: 14 }));
      renderPage();
      expect(await screen.findByText('14 days after the due date')).toBeTruthy();
    });

    it('turns the rule on with the number of days entered', async () => {
      const fetchMock = mockFetch(
        routes({ ...SCHEDULE, pause_if_previous_overdue_days: null }, [
          { match: PATCH, respond: () => ({ ...SCHEDULE, pause_if_previous_overdue_days: 10 }) },
        ]),
      );
      renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'Change overdue rule' }));
      fireEvent.click(await screen.findByLabelText(/Pause the schedule/));
      fireEvent.change(screen.getByLabelText(/Pause after/), { target: { value: '10' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));

      await waitFor(() => expect(screen.getByText('Pauses after 10 days overdue')).toBeTruthy());
      expect(patchBody(fetchMock)).toEqual({ pause_if_previous_overdue_days: 10 });
    });

    it('turns the rule off by sending null', async () => {
      const fetchMock = mockFetch(
        routes({ ...SCHEDULE, pause_if_previous_overdue_days: 14 }, [
          { match: PATCH, respond: () => ({ ...SCHEDULE, pause_if_previous_overdue_days: null }) },
        ]),
      );
      renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'Change overdue rule' }));
      fireEvent.click(await screen.findByLabelText(/Keep going/));
      fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));

      await waitFor(() => expect(screen.getByText('Overdue rule turned off')).toBeTruthy());
      expect(patchBody(fetchMock)).toEqual({ pause_if_previous_overdue_days: null });
    });

    it('rejects a number of days outside 1 to 365 without calling the API', async () => {
      const fetchMock = mockFetch(routes({ ...SCHEDULE, pause_if_previous_overdue_days: 14 }));
      renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'Change overdue rule' }));
      fireEvent.change(await screen.findByLabelText(/Pause after/), { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));

      expect(await screen.findByText('Enter a whole number of days from 1 to 365.')).toBeTruthy();
      expect(fetchMock.calls.some((c) => c.method === 'PATCH')).toBe(false);
    });

    it('says that changing the rule does not resume a schedule it paused', async () => {
      mockFetch(
        routes({
          ...SCHEDULE,
          status: 'paused',
          pause_reason: 'previous_invoice_overdue',
          pause_if_previous_overdue_days: 14,
        }),
      );
      renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'Change overdue rule' }));
      expect(await screen.findByText(/Changing the rule does not resume it/)).toBeTruthy();
    });
  });

  it('is read-only once a schedule has been cancelled', async () => {
    mockFetch(routes({ ...SCHEDULE, status: 'cancelled' }));
    renderPage();

    await screen.findByRole('heading', { level: 1, name: 'Monthly design retainer' });
    expect(screen.queryByRole('button', { name: /Pause|Resume|End this schedule|Create next invoice now|Change overdue rule/ })).toBeNull();
    expect(screen.queryByLabelText(/Issue automatically/)).toBeNull();
  });

  describe('create next invoice now', () => {
    const URL = 'POST /api/recurring-invoices/rec-1/create-next-invoice';
    const CREATED = {
      created: true,
      will_auto_issue_on: null,
      occurrence: { ...occurrence(4, '01', 'draft'), invoice_id: 'inv-4', period_start: '2027-01-01' },
      schedule: SCHEDULE,
    };
    const bodyOf = (fetchMock: ReturnType<typeof mockFetch>) =>
      JSON.parse(String(fetchMock.calls.find((c) => c.method === 'POST')?.init?.body));

    it('explains what will happen, then creates the draft for the date it showed', async () => {
      const fetchMock = mockFetch(routes(SCHEDULE, [{ match: URL, respond: () => json(CREATED, 201) }]));
      renderPage();

      fireEvent.click(
        (await screen.findAllByRole('button', {
          name: /Create next invoice now/,
        }))[0],
      );

      expect(await screen.findByText('Create the next invoice now?')).toBeTruthy();
      expect(screen.getByText(/1 Jan 2027 to 31 Jan 2027/)).toBeTruthy();
      expect(screen.getByText(/moves on to 1 Feb 2027/)).toBeTruthy();
      expect(screen.getByText('It stays a draft until you issue it.')).toBeTruthy();
      expect(fetchMock.calls.some((c) => c.method === 'POST')).toBe(false);

      fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));

      await waitFor(() => expect(screen.getByText('Draft created for 1 Jan 2027')).toBeTruthy());
      expect(bodyOf(fetchMock)).toEqual({ expected_next_run_date: '2027-01-01', override_overdue_guard: false });
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('says when Bagg will issue the draft itself on an auto-issue schedule', async () => {
      mockFetch(routes({ ...SCHEDULE, issue_mode: 'auto_issue' }));
      renderPage();

      fireEvent.click(
        (await screen.findAllByRole('button', {
          name: /Create next invoice now/,
        }))[0],
      );

      expect(await screen.findByText(/Bagg will issue it on 1 Jan 2027, as usual/)).toBeTruthy();
    });

    it('asks again, naming the overdue invoice, before overriding the overdue rule', async () => {
      let call = 0;
      const fetchMock = mockFetch(
        routes(SCHEDULE, [
          {
            match: URL,
            respond: () =>
              call++ === 0
                ? json(
                    {
                      detail: {
                        code: 'previous_invoice_overdue',
                        message: 'The last invoice from this schedule is overdue.',
                        invoice_number: 'INV-003',
                        days_overdue: 17,
                        threshold_days: 7,
                      },
                    },
                    409,
                  )
                : json(CREATED, 201),
          },
        ]),
      );
      renderPage();

      fireEvent.click(
        (await screen.findAllByRole('button', {
          name: /Create next invoice now/,
        }))[0],
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Create draft' }));

      expect(await screen.findByText('The last invoice is overdue')).toBeTruthy();
      expect(screen.getByText(/INV-003 is 17 days overdue/)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Create anyway' }));

      await waitFor(() => expect(screen.getByText('Draft created for 1 Jan 2027')).toBeTruthy());
      const posts = fetchMock.calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(String(c.init?.body)));
      expect(posts.map((p) => p.override_overdue_guard)).toEqual([false, true]);
    });

    it('reloads and explains when the schedule changed since it was opened', async () => {
      mockFetch(
        routes(SCHEDULE, [
          {
            match: URL,
            respond: () =>
              json(
                { detail: { code: 'schedule_changed', message: 'This schedule changed while you were looking at it.' } },
                409,
              ),
          },
        ]),
      );
      renderPage();

      fireEvent.click(
        (await screen.findAllByRole('button', {
          name: /Create next invoice now/,
        }))[0],
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Create draft' }));

      expect(await screen.findByText('This schedule changed while you were looking at it.')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('is not offered while paused', async () => {
      mockFetch(routes({ ...SCHEDULE, status: 'paused' }));
      renderPage();

      expect(
        (await screen.findAllByRole('button', { name: /Resume/ }))[0],
      ).toBeTruthy();
      expect(
        screen.queryAllByRole('button', {
          name: /Create next invoice now/,
        }),
      ).toHaveLength(0);
    });
  });
});
