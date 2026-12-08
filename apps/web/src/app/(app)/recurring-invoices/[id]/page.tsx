'use client';

import { use, useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, FileText, LoaderCircle, Pause, Play } from 'lucide-react';

import {
  Alert,
  Button,
  buttonStyles,
  Card,
  Dialog,
  ErrorState,
  PageHeader,
  RadioGroup,
  StatCard,
  Timeline,
} from '@/components/ui';
import type { TimelineItem } from '@/components/ui';
import { useCurrentBreadcrumb } from '@/components/navigation/BreadcrumbContext';
import { Money } from '@/components/money/Money';
import { StatusPill } from '@/components/status';
import { formatDate, todayIso } from '@/lib/date';
import { cn } from '@/lib/cn';
import {
  addDaysIso,
  describeFrequency,
  relativeDays,
  scheduleTotals,
  summarizeOccurrences,
  upcomingRunDates,
} from '@/lib/recurring-schedule';
import { RecurringSchedule } from '../page';

const API_BASE = '/api';

interface Occurrence {
  invoice_id: string;
  invoice_number?: string | null;
  invoice_status: string;
  period_key: string;
  period_start: string;
  period_end: string;
  recurring_label: string;
  due_date?: string | null;
  total_minor: number;
  currency: string;
  created_at: string;
}

interface ClientDetail {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
}

type ScheduleAction = 'pause' | 'resume' | 'cancel';

const MODE_OPTIONS = (leadDays: number) => [
  {
    value: 'draft',
    label: 'Review first',
    description:
      leadDays > 0
        ? `Bagg drafts each invoice ${leadDays} ${leadDays === 1 ? 'day' : 'days'} early. You check it, then issue it.`
        : 'Bagg drafts each invoice on its date. You check it, then issue it.',
  },
  {
    value: 'auto_issue',
    label: 'Issue automatically',
    description: 'Bagg issues each invoice on its date. Sending it to your client is still up to you.',
  },
];

function endRuleText(s: RecurringSchedule): string {
  if (s.end_rule === 'never') return 'Never, until you end it';
  if (s.end_rule === 'after_count') {
    return `After ${s.end_after_count} ${s.end_after_count === 1 ? 'invoice' : 'invoices'} (${s.generated_count} done)`;
  }
  return `On ${formatDate(s.end_date ?? '')}`;
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-line py-2.5 first:border-t-0 first:pt-0">
      <dt className="text-caption text-text-soft">{label}</dt>
      <dd className="text-right text-body font-bold text-ink">{children}</dd>
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  onClose,
  onConfirm,
  loading,
  error,
  cancelLabel = 'Cancel',
  confirmLabel,
  danger = false,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onConfirm: () => void;
  loading: boolean;
  error: string | null;
  cancelLabel?: string;
  confirmLabel: string;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className="space-y-4 p-4">
        <p className="text-body text-text-soft">{children}</p>
        {error && <Alert variant="error">{error}</Alert>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'outline' : 'accent'}
            onClick={onConfirm}
            loading={loading}
            className={cn(danger && 'border-danger text-danger hover:bg-danger/10')}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export default function RecurringScheduleDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const scheduleId = use(params).id;

  const [schedule, setSchedule] = useState<RecurringSchedule | null>(null);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [client, setClient] = useState<ClientDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [dialog, setDialog] = useState<ScheduleAction | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [modeSaving, setModeSaving] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [schedRes, occRes] = await Promise.all([
        fetch(`${API_BASE}/recurring-invoices/${scheduleId}`, { credentials: 'include' }),
        fetch(`${API_BASE}/recurring-invoices/${scheduleId}/invoices`, { credentials: 'include' }),
      ]);

      if (!schedRes.ok) {
        throw new Error('Recurring schedule not found');
      }

      const schedData: RecurringSchedule = await schedRes.json();
      setSchedule(schedData);

      if (occRes.ok) {
        const occData = await occRes.json();
        setOccurrences(Array.isArray(occData) ? occData : occData.items || []);
      }

      if (schedData.client_id) {
        const clientRes = await fetch(`${API_BASE}/clients/${schedData.client_id}`, {
          credentials: 'include',
        });
        if (clientRes.ok) {
          setClient(await clientRes.json());
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load details');
    } finally {
      setLoading(false);
    }
  }, [scheduleId]);

  const { setCurrentLabel } = useCurrentBreadcrumb();

  useEffect(() => {
    setCurrentLabel(schedule?.name ?? null);
    return () => setCurrentLabel(null);
  }, [schedule?.name, setCurrentLabel]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function closeDialog() {
    setDialog(null);
    setActionError(null);
  }

  async function runAction(action: ScheduleAction) {
    setActionLoading(true);
    setActionError(null);
    try {
      const res = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}/${action}`, {
        method: 'POST',
        credentials: 'include',
        ...(action === 'resume' && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ missed_period_policy: 'skip_missed' }),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || `Failed to ${action} schedule`);
      }
      setDialog(null);
      await loadData();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : `Failed to ${action}`);
    } finally {
      setActionLoading(false);
    }
  }

  async function changeMode(next: string) {
    if (!schedule || next === schedule.issue_mode) return;

    const previous = schedule.issue_mode;
    const issueMode = next as RecurringSchedule['issue_mode'];

    setModeError(null);
    setModeSaving(true);
    setSchedule({ ...schedule, issue_mode: issueMode });

    try {
      const res = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ issue_mode: issueMode }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || 'Could not change how invoices are created');
      }
      setSchedule(await res.json());
    } catch (err: unknown) {
      setSchedule((current) => (current ? { ...current, issue_mode: previous } : current));
      setModeError(err instanceof Error ? err.message : 'Could not change how invoices are created');
    } finally {
      setModeSaving(false);
    }
  }

  if (loading && !schedule) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <LoaderCircle className="h-8 w-8 animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !schedule) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <ErrorState
          title="Schedule unavailable"
          description={error || 'This recurring schedule could not be found.'}
          retryLabel="Try again"
          onRetry={() => void loadData()}
          action={
            <Link href="/recurring-invoices" className={buttonStyles({ variant: 'outline', zone: 'calm' })}>
              <ArrowLeft aria-hidden className="h-4 w-4" />
              All recurring schedules
            </Link>
          }
        />
      </div>
    );
  }

  const today = todayIso();
  const isActive = schedule.status === 'active';
  const isPaused = schedule.status === 'paused';
  const canEditMode = isActive || isPaused;
  const frequencyText = describeFrequency(schedule.frequency, schedule.interval);
  const { subtotalMinor, taxMinor, whtMinor, netPayableMinor } = scheduleTotals(schedule);
  const money = summarizeOccurrences(occurrences);
  const hasAdjustments = schedule.discount_minor > 0 || taxMinor > 0 || whtMinor > 0;
  const newestFirst = [...occurrences].sort((a, b) => b.period_start.localeCompare(a.period_start));

  const upcoming: TimelineItem[] = upcomingRunDates(schedule, 3).map((runDate, index) => {
    const draftDate = addDaysIso(runDate, -schedule.draft_lead_days);
    let description: string;
    if (schedule.issue_mode === 'auto_issue') {
      description = 'Bagg issues it on the day.';
    } else if (schedule.draft_lead_days === 0) {
      description = 'Draft appears on the day.';
    } else if (draftDate <= today) {
      description = 'Draft is due to be created now.';
    } else {
      description = `Draft appears ${formatDate(draftDate)}.`;
    }

    return {
      id: runDate,
      title: `Invoice dated ${formatDate(runDate)}`,
      description,
      trailing: (
        <span className="text-caption text-text-soft">
          Due {formatDate(addDaysIso(runDate, schedule.due_date_offset_days))}
        </span>
      ),
      tone: index === 0 ? 'default' : 'muted',
    };
  });

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 pb-32 sm:p-6 sm:pb-6 lg:p-8">
      <div className="space-y-3">
        <Link
          href="/recurring-invoices"
          className={buttonStyles({ variant: 'ghost', zone: 'calm' })}
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Recurring invoices
        </Link>

        <PageHeader
          eyebrow="Recurring invoice"
          title={schedule.name}
          description={
            <>
              {client ? (
                <Link
                  href={`/clients/${client.id}`}
                  className="font-bold text-ink underline hover:text-mango"
                >
                  {client.name}
                </Link>
              ) : (
                'Client'
              )}
              {' · '}
              {schedule.currency}
            </>
          }
          metadata={
            <span
              className={cn(
                'inline-flex rounded-full border px-2.5 py-1 text-caption font-bold uppercase tracking-wide',
                isActive
                  ? 'border-ink bg-leaf text-on-leaf'
                  : isPaused
                    ? 'border-ink bg-sun text-on-sun'
                    : 'border-line bg-surface-tint text-text-soft',
              )}
            >
              {schedule.status}
            </span>
          }
          actions={
            <>
              {isActive && (
                <Button variant="outline" zone="calm" onClick={() => setDialog('pause')}>
                  <Pause aria-hidden className="h-4 w-4" />
                  Pause
                </Button>
              )}
              {isPaused && (
                <Button zone="calm" onClick={() => setDialog('resume')}>
                  <Play aria-hidden className="h-4 w-4" />
                  Resume
                </Button>
              )}
            </>
          }
        />
      </div>

      <Card tone="sun" className="p-5 sm:p-6">
        <div className="grid gap-5 sm:grid-cols-2 sm:items-end">
          <div>
            <p className="text-caption font-bold uppercase tracking-wide">{frequencyText}</p>
            <Money
              amountMinor={netPayableMinor}
              currency={schedule.currency}
              className="mt-1 block text-amount-m font-black"
            />
            <p className="mt-2 text-body">
              per invoice
              {hasAdjustments ? ' after discount, tax and withholding tax' : ''} · due{' '}
              {schedule.due_date_offset_days} {schedule.due_date_offset_days === 1 ? 'day' : 'days'} after it is dated
            </p>
          </div>

          <div className="border-t-2 border-ink pt-4 sm:border-l-2 sm:border-t-0 sm:pl-5 sm:pt-0">
            {isActive ? (
              <>
                <p className="text-caption font-bold uppercase tracking-wide">Next invoice</p>
                <p className="mt-1 text-title-l font-black">{formatDate(schedule.next_run_date)}</p>
                <p className="text-body">{relativeDays(today, schedule.next_run_date)}</p>
              </>
            ) : isPaused ? (
              <>
                <p className="text-caption font-bold uppercase tracking-wide">Paused</p>
                <p className="mt-1 text-body">
                  No invoices are being created. Resuming skips any dates missed while paused.
                </p>
              </>
            ) : (
              <>
                <p className="text-caption font-bold uppercase tracking-wide">
                  {schedule.status === 'completed' ? 'Completed' : 'Ended'}
                </p>
                <p className="mt-1 text-body">
                  This schedule will not create any more invoices. Invoices already created are untouched.
                </p>
              </>
            )}
          </div>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="min-w-0 space-y-6">
          {isActive && (
            <Card zone="calm" className="space-y-4 p-5 sm:p-6">
              <h2 className="text-heading font-black text-ink">What happens next</h2>
              <Timeline
                ariaLabel="Upcoming invoices"
                items={upcoming}
                emptyMessage="This schedule has no invoices left to create."
              />
            </Card>
          )}

          {canEditMode && (
            <Card zone="calm" className="space-y-3 p-5 sm:p-6">
              <RadioGroup
                label="How invoices are created"
                variant="cards"
                columns={2}
                name="issue_mode"
                value={schedule.issue_mode}
                options={MODE_OPTIONS(schedule.draft_lead_days)}
                onChange={(value) => void changeMode(value)}
                disabled={modeSaving}
              />
              {modeError && <Alert variant="error">{modeError}</Alert>}
            </Card>
          )}

          {occurrences.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-3">
              <StatCard
                zone="calm"
                label="Invoiced so far"
                value={<Money amountMinor={money.invoicedMinor} currency={schedule.currency} />}
              />
              <StatCard
                zone="calm"
                label="Paid"
                value={<Money amountMinor={money.paidMinor} currency={schedule.currency} />}
              />
              <StatCard
                zone="calm"
                label="Not yet paid"
                value={<Money amountMinor={money.unpaidMinor} currency={schedule.currency} />}
              />
            </div>
          )}

          <Card zone="calm" className="space-y-4 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-heading font-black text-ink">Invoices from this schedule</h2>
              <span className="text-caption text-text-muted">
                {occurrences.length} {occurrences.length === 1 ? 'invoice' : 'invoices'}
              </span>
            </div>

            {newestFirst.length === 0 ? (
              <div className="border border-dashed border-line p-8 text-center">
                <FileText aria-hidden className="mx-auto h-8 w-8 text-text-muted" />
                <p className="mt-2 font-bold text-ink">No invoices yet</p>
                <p className="mt-1 text-caption text-text-soft">
                  {isActive
                    ? schedule.issue_mode === 'auto_issue'
                      ? `Bagg will issue the first invoice on ${formatDate(schedule.next_run_date)}.`
                      : `The first draft will be created for your review ahead of ${formatDate(schedule.next_run_date)}.`
                    : 'This schedule has not created any invoices.'}
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {newestFirst.map((occ) => (
                  <li key={occ.invoice_id}>
                    <Link
                      href={`/invoices/${occ.invoice_id}`}
                      className="flex flex-col gap-2 border-brut border-ink bg-surface p-3 transition-colors hover:bg-surface-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mango sm:flex-row sm:items-center sm:justify-between sm:p-4"
                    >
                      <div className="min-w-0">
                        <p className="font-extrabold text-ink">{occ.invoice_number || 'Draft'}</p>
                        <p className="text-caption text-text-soft">
                          {formatDate(occ.period_start)} – {formatDate(occ.period_end)}
                          {occ.due_date ? ` · due ${formatDate(occ.due_date)}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-3 sm:justify-end">
                        <Money
                          amountMinor={occ.total_minor}
                          currency={occ.currency}
                          className="text-amount-s font-bold"
                        />
                        <StatusPill status={occ.invoice_status} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="min-w-0 space-y-6">
          <Card zone="calm" className="space-y-3 p-5">
            <h2 className="text-heading font-black text-ink">Schedule</h2>
            <dl>
              <DetailRow label="Repeats">{frequencyText}</DetailRow>
              <DetailRow label="Started">{formatDate(schedule.start_date)}</DetailRow>
              <DetailRow label="Ends">{endRuleText(schedule)}</DetailRow>
              <DetailRow label="Invoices created">{schedule.generated_count.toLocaleString()}</DetailRow>
            </dl>
          </Card>

          <Card zone="calm" className="space-y-3 p-5">
            <h2 className="text-heading font-black text-ink">Each invoice includes</h2>
            <ul className="space-y-2">
              {schedule.items.map((item, idx) => (
                <li key={idx} className="flex items-start justify-between gap-3 text-body">
                  <span className="min-w-0 font-bold text-ink">
                    {item.description}
                    {item.quantity > 1 && <span className="font-normal text-text-soft"> × {item.quantity}</span>}
                  </span>
                  <Money
                    amountMinor={item.quantity * item.unit_price_minor}
                    currency={schedule.currency}
                    className="shrink-0 font-bold text-ink"
                  />
                </li>
              ))}
            </ul>
            {hasAdjustments && (
              <dl className="space-y-1 border-t border-line pt-3 text-caption text-text-soft">
                <div className="flex justify-between">
                  <dt>Subtotal</dt>
                  <dd><Money amountMinor={subtotalMinor} currency={schedule.currency} /></dd>
                </div>
                {schedule.discount_minor > 0 && (
                  <div className="flex justify-between">
                    <dt>Discount</dt>
                    <dd>-<Money amountMinor={schedule.discount_minor} currency={schedule.currency} /></dd>
                  </div>
                )}
                {taxMinor > 0 && (
                  <div className="flex justify-between">
                    <dt>Tax ({schedule.tax_rate_percent}%)</dt>
                    <dd><Money amountMinor={taxMinor} currency={schedule.currency} /></dd>
                  </div>
                )}
                {whtMinor > 0 && (
                  <div className="flex justify-between">
                    <dt>WHT ({schedule.wht_rate_percent}%)</dt>
                    <dd>-<Money amountMinor={whtMinor} currency={schedule.currency} /></dd>
                  </div>
                )}
              </dl>
            )}
            {schedule.notes && (
              <p className="border-t border-line pt-3 text-caption text-text-soft">{schedule.notes}</p>
            )}
          </Card>

          {canEditMode && (
            <Button
              variant="ghost"
              zone="calm"
              className="text-danger underline"
              onClick={() => setDialog('cancel')}
            >
              End this schedule
            </Button>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={dialog === 'pause'}
        title="Pause recurring schedule"
        onClose={closeDialog}
        onConfirm={() => void runAction('pause')}
        loading={actionLoading}
        error={actionError}
        confirmLabel="Confirm pause"
      >
        Pausing this schedule halts future invoice generation. No new drafts or automatic charges will be
        created while paused.
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'resume'}
        title="Resume recurring schedule"
        onClose={closeDialog}
        onConfirm={() => void runAction('resume')}
        loading={actionLoading}
        error={actionError}
        confirmLabel="Confirm resume"
      >
        Resuming reactivates generation. Any billing periods that elapsed while paused will be skipped and
        will not be backfilled.
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'cancel'}
        title="End recurring schedule"
        onClose={closeDialog}
        onConfirm={() => void runAction('cancel')}
        loading={actionLoading}
        error={actionError}
        cancelLabel="Keep schedule"
        confirmLabel="End schedule"
        danger
      >
        Are you sure you want to end this recurring schedule? This cannot be undone. Invoices already created
        will remain intact.
      </ConfirmDialog>
    </div>
  );
}
