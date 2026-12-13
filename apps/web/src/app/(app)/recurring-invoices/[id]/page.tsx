'use client';

import { use, useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, FilePlus, FileText, LoaderCircle, Pause, Play } from 'lucide-react';

import {
  Alert,
  Button,
  buttonStyles,
  Card,
  DetailHeader,
  Dialog,
  ErrorState,
  NumberField,
  RadioGroup,
  Timeline,
  useToast,
} from '@/components/ui';
import type {
  DetailHeaderAction,
  TimelineItem,
} from '@/components/ui';
import { useCurrentBreadcrumb } from '@/components/navigation/BreadcrumbContext';
import { Money } from '@/components/money/Money';
import { StatusPill } from '@/components/status';
import { formatDate, todayIso } from '@/lib/date';
import { cn } from '@/lib/cn';
import {
  addDaysIso,
  createNextPreview,
  describeFrequency,
  relativeDays,
  resumePreview,
  scheduleTotals,
  summarizeOccurrences,
  upcomingRunDates,
} from '@/lib/recurring-schedule';
import { RecurringSchedule } from '../page';

const API_BASE = '/api';

/** The most invoices the API returns in one page. */
const OCCURRENCE_PAGE_SIZE = 100;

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

/** What resuming a paused schedule would do, as worked out by the API. */
interface ResumeInfo {
  next_run_date: string;
  skipped_count: number;
  skipped_dates: string[];
  ends_on_resume: boolean;
  will_pause_again: boolean;
  previous_invoice: {
    invoice_id: string;
    invoice_number?: string | null;
    due_date: string;
    days_overdue: number;
  } | null;
  client_missing: boolean;
}

/** Something the API says is stopping the schedule from doing its job. */
interface AttentionItem {
  kind: 'plan_blocked' | 'generation_failed' | 'generation_late' | 'auto_issue_failed';
  since: string | null;
  expected_date: string | null;
  days_late: number | null;
  invoice_id: string | null;
}

interface ClientDetail {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
}

type ScheduleAction = 'pause' | 'resume' | 'cancel';
type DialogKind = ScheduleAction | 'create-next' | 'overdue-rule';

interface OverdueConflict {
  invoice_number?: string | null;
  days_overdue: number;
  threshold_days: number;
}

/** The API answers 409s with { detail: { code, message, ...details } }; other errors use a string. */
function readError(data: { detail?: unknown }): { code?: string; message?: string; details: Record<string, unknown> } {
  const detail = data?.detail;
  if (detail && typeof detail === 'object') {
    const { code, message, ...details } = detail as Record<string, unknown>;
    return {
      code: typeof code === 'string' ? code : undefined,
      message: typeof message === 'string' ? message : undefined,
      details,
    };
  }
  return { message: typeof detail === 'string' ? detail : undefined, details: {} };
}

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
        <div className="space-y-2 text-body text-text-soft">{children}</div>
        {open && error && <Alert variant="error">{error}</Alert>}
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
  const [occurrenceTotal, setOccurrenceTotal] = useState(0);
  const [client, setClient] = useState<ClientDetail | null>(null);
  const [resumeInfo, setResumeInfo] = useState<ResumeInfo | null>(null);
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { toast } = useToast();

  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [overdue, setOverdue] = useState<OverdueConflict | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [ruleOn, setRuleOn] = useState(false);
  const [ruleDays, setRuleDays] = useState('14');

  const [modeSaving, setModeSaving] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [schedRes, occRes] = await Promise.all([
        fetch(`${API_BASE}/recurring-invoices/${scheduleId}`, { credentials: 'include' }),
        fetch(`${API_BASE}/recurring-invoices/${scheduleId}/invoices?limit=${OCCURRENCE_PAGE_SIZE}`, {
          credentials: 'include',
        }),
      ]);

      if (!schedRes.ok) {
        throw new Error('Recurring schedule not found');
      }

      const schedData: RecurringSchedule = await schedRes.json();
      setSchedule(schedData);

      if (occRes.ok) {
        const occData = await occRes.json();
        const items: Occurrence[] = Array.isArray(occData) ? occData : occData.items || [];
        setOccurrences(items);
        setOccurrenceTotal(Array.isArray(occData) ? items.length : (occData.total ?? items.length));
      }

      // What needs attention is worked out by the API in the workspace's time zone. Optional.
      setAttention([]);
      try {
        const attentionRes = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}/attention`, {
          credentials: 'include',
        });
        if (attentionRes.ok) {
          const attentionData = await attentionRes.json();
          setAttention(Array.isArray(attentionData.items) ? attentionData.items : []);
        }
      } catch {
        // The page works without it.
      }

      // Ask the API what resuming would do. If that fails, the page falls back to its own estimate.
      setResumeInfo(null);
      if (schedData.status === 'paused') {
        try {
          const previewRes = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}/resume-preview`, {
            credentials: 'include',
          });
          if (previewRes.ok) {
            setResumeInfo(await previewRes.json());
          }
        } catch {
          // Optional: the page still works without the preview.
        }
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
    setOverdue(null);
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

  async function createNextInvoice(overrideOverdueGuard = false) {
    if (!schedule) return;

    setActionLoading(true);
    setActionError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}/create-next-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          expected_next_run_date: schedule.next_run_date,
          override_overdue_guard: overrideOverdueGuard,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const { code, message, details } = readError(data);

        if (code === 'previous_invoice_overdue') {
          setOverdue({
            invoice_number: (details.invoice_number as string | null | undefined) ?? null,
            days_overdue: Number(details.days_overdue),
            threshold_days: Number(details.threshold_days),
          });
          return;
        }

        if (code === 'schedule_changed' || code === 'schedule_ended' || code === 'schedule_not_active') {
          closeDialog();
          setNotice(message ?? 'This schedule changed. Check the next invoice date and try again.');
          await loadData();
          return;
        }

        throw new Error(message ?? 'Could not create the invoice');
      }

      closeDialog();
      const autoIssueOn: string | null = data.will_auto_issue_on ?? null;
      toast({
        tone: 'success',
        title: `Draft created for ${formatDate(data.occurrence.period_start)}`,
        description: autoIssueOn
          ? `Bagg will issue it on ${formatDate(autoIssueOn)}.`
          : 'Review it, then issue it when you are ready.',
        action: { label: 'Open draft', href: `/invoices/${data.occurrence.invoice_id}` },
      });
      await loadData();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Could not create the invoice');
    } finally {
      setActionLoading(false);
    }
  }

  function openOverdueRule() {
    const current = schedule?.pause_if_previous_overdue_days ?? null;
    setRuleOn(current !== null);
    setRuleDays(String(current ?? 14));
    setActionError(null);
    setDialog('overdue-rule');
  }

  async function saveOverdueRule() {
    const days = Number(ruleDays);
    if (ruleOn && (!Number.isInteger(days) || days < 1 || days > 365)) {
      setActionError('Enter a whole number of days from 1 to 365.');
      return;
    }

    setActionLoading(true);
    setActionError(null);
    try {
      const res = await fetch(`${API_BASE}/recurring-invoices/${scheduleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pause_if_previous_overdue_days: ruleOn ? days : null }),
      });
      if (!res.ok) {
        const { message } = readError(await res.json().catch(() => ({})));
        throw new Error(message ?? 'Could not save the rule');
      }
      closeDialog();
      toast({
        tone: 'success',
        title: ruleOn ? `Pauses after ${days} days overdue` : 'Overdue rule turned off',
        description: 'Applies to the next time Bagg checks this schedule.',
      });
      await loadData();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Could not save the rule');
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
  const pausedBy = isPaused ? (schedule.pause_reason ?? 'unknown') : null;
  const bySystem = pausedBy === 'previous_invoice_overdue' || pausedBy === 'client_missing';
  const clientGone = pausedBy === 'client_missing' || resumeInfo?.client_missing === true;
  const willPauseAgain = resumeInfo?.will_pause_again === true;
  // Resuming a schedule that would be paused again straight away does nothing useful.
  const canResume = isPaused && !clientGone && !willPauseAgain;
  const pausedOn = schedule.paused_at ? formatDate(schedule.paused_at.slice(0, 10)) : null;
  const frequencyText = describeFrequency(schedule.frequency, schedule.interval);
  const { subtotalMinor, taxMinor, whtMinor, netPayableMinor } = scheduleTotals(schedule);
  const money = summarizeOccurrences(occurrences);
  // Floor the displayed percentage so a schedule with a small balance never reads as fully paid.
  const paidShare = money.invoicedMinor > 0 ? money.paidMinor / money.invoicedMinor : 0;
  const fullyPaid = money.invoicedMinor > 0 && money.unpaidMinor === 0;
  const paidPercent = fullyPaid ? 100 : Math.floor(paidShare * 100);
  // The API pages its results. Totals from a partial list would be wrong, so they are only shown
  // when every invoice has been loaded.
  const hasEveryInvoice = occurrences.length >= occurrenceTotal;
  const hasAdjustments = schedule.discount_minor > 0 || taxMinor > 0 || whtMinor > 0;
  const newestFirst = [...occurrences].sort((a, b) => b.period_start.localeCompare(a.period_start));

  const preview = createNextPreview(schedule, today);
  const estimate = resumePreview(schedule, today);
  const resume = resumeInfo
    ? {
        nextRunDate: resumeInfo.next_run_date,
        skippedCount: resumeInfo.skipped_count,
        skippedDates: resumeInfo.skipped_dates,
        endsOnResume: resumeInfo.ends_on_resume,
      }
    : estimate;
  const blockingInvoice = resumeInfo?.previous_invoice ?? null;
  // The newest invoice is what the overdue rule looks at.
  const lastInvoice = newestFirst[0] ?? null;
  const lastInvoiceName = lastInvoice?.invoice_number ?? 'The last invoice';
  // Only used when the API could not say whether resuming would stick.
  const pausesAgainWarning = `If ${lastInvoice?.invoice_number ?? 'that invoice'} is still unpaid, Bagg pauses this schedule again the next time it checks.`;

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

  const primaryAction: DetailHeaderAction | undefined =
    isPaused && canResume
      ? {
          label: 'Resume',
          icon: <Play aria-hidden className="h-4 w-4" />,
          onClick: () => setDialog('resume'),
        }
      : isActive && upcoming.length > 0
        ? {
            label: 'Create next invoice now',
            phoneLabel: 'Create now',
            icon: <FilePlus aria-hidden className="h-4 w-4" />,
            onClick: () => setDialog('create-next'),
          }
        : undefined;

  const secondaryAction: DetailHeaderAction | undefined = isActive
    ? {
        label: 'Pause',
        icon: <Pause aria-hidden className="h-4 w-4" />,
        onClick: () => setDialog('pause'),
      }
    : undefined;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 pb-32 sm:p-6 sm:pb-6 lg:p-8">
      <DetailHeader
        backHref="/recurring-invoices"
        backLabel="Recurring invoices"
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
          <>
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
            {attention.length > 0 && (
              <span className="inline-flex rounded-full border border-ink bg-pink px-2.5 py-1 text-caption font-bold uppercase tracking-wide text-on-pink">
                Needs attention
              </span>
            )}
          </>
        }
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        menuLabel="recurring invoice"
      />

      {notice && <Alert variant="info">{notice}</Alert>}

      {attention.map((item) => {
        const invoiceDate = item.expected_date ? formatDate(item.expected_date) : null;
        const createNowAction =
          isActive && upcoming.length > 0 ? (
            <Button zone="calm" onClick={() => setDialog('create-next')}>
              Create next invoice now
            </Button>
          ) : undefined;

        if (item.kind === 'auto_issue_failed') {
          const stillRetrying = item.expected_date !== null && item.expected_date >= today;
          return (
            <Alert
              key={item.kind}
              variant="error"
              title={invoiceDate ? `The ${invoiceDate} invoice was not issued` : 'An invoice was not issued'}
              action={
                <span className="flex flex-wrap gap-2">
                  {item.invoice_id && (
                    <Link
                      href={`/invoices/${item.invoice_id}`}
                      className={buttonStyles({ variant: 'outline', zone: 'calm' })}
                    >
                      Review and issue it
                    </Link>
                  )}
                  {schedule.issue_mode === 'auto_issue' && canEditMode && (
                    <Button variant="outline" zone="calm" onClick={() => void changeMode('draft')}>
                      Switch to Review first
                    </Button>
                  )}
                </span>
              }
            >
              It is still a draft.{' '}
              {stillRetrying
                ? 'Bagg keeps trying until the end of that day.'
                : 'Auto-issue only runs on the invoice date, so Bagg will not try again on its own.'}
            </Alert>
          );
        }

        if (item.kind === 'generation_failed') {
          return (
            <Alert
              key={item.kind}
              variant="error"
              title={invoiceDate ? `Bagg could not create the ${invoiceDate} invoice` : 'Bagg could not create the next invoice'}
              action={createNowAction}
            >
              It hit an error{item.since ? ` on ${formatDate(item.since)}` : ''} and keeps trying. You can create it yourself now.
            </Alert>
          );
        }

        if (item.kind === 'generation_late') {
          const days = item.days_late ?? 0;
          return (
            <Alert
              key={item.kind}
              variant="warning"
              title={invoiceDate ? `The ${invoiceDate} invoice has not been created` : 'The next invoice has not been created'}
              action={createNowAction}
            >
              Bagg should have created it on {item.since ? formatDate(item.since) : 'its date'}, {days}{' '}
              {days === 1 ? 'day' : 'days'} ago. It keeps trying.
            </Alert>
          );
        }

        return (
          <Alert key={item.kind} variant="warning" title="Your plan no longer includes recurring invoices">
            No invoices are being created. Nothing is lost: upgrade your plan and this schedule carries on.
          </Alert>
        );
      })}

      {pausedBy === 'previous_invoice_overdue' && (
        <Alert
          variant="warning"
          title={pausedOn ? `Bagg paused this on ${pausedOn}` : 'Bagg paused this schedule'}
          action={
            lastInvoice ? (
              <Link
                href={`/invoices/${lastInvoice.invoice_id}`}
                className={buttonStyles({ variant: 'outline', zone: 'calm' })}
              >
                View {lastInvoice.invoice_number ?? 'the invoice'}
              </Link>
            ) : undefined
          }
        >
          {lastInvoiceName}
          {lastInvoice?.due_date ? `, due ${formatDate(lastInvoice.due_date)},` : ''} was still unpaid past your{' '}
          {schedule.pause_if_previous_overdue_days} day rule.
        </Alert>
      )}

      {clientGone && (
        <Alert variant="warning" title={pausedOn ? `Bagg paused this on ${pausedOn}` : 'Bagg paused this schedule'}>
          The client for this schedule no longer exists, so no invoice can be created. You can end the schedule.
        </Alert>
      )}

      <Card tone={isPaused ? 'surface' : 'sun'} className="p-5 sm:p-6">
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
                <p className="text-caption font-bold uppercase tracking-wide">
                  {bySystem ? 'Paused by Bagg' : pausedOn ? `Paused since ${pausedOn}` : 'Paused'}
                </p>
                <p className="mt-1 text-body">No invoices are being created while it is paused.</p>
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
          {isPaused && !clientGone && willPauseAgain && blockingInvoice && (
            <Card zone="calm" className="space-y-3 p-5 sm:p-6">
              <h2 className="text-heading font-black text-ink">Why it cannot resume yet</h2>
              <p className="text-body">
                {blockingInvoice.invoice_number ?? 'The last invoice'}, due {formatDate(blockingInvoice.due_date)}, is{' '}
                {blockingInvoice.days_overdue} days overdue, past your {schedule.pause_if_previous_overdue_days} day
                rule. If you resumed now, Bagg would pause this schedule again straight away.
              </p>
              <p className="text-body font-bold text-ink">
                Once it is paid, or its payment is confirmed, you can resume.
              </p>
              <Link
                href={`/invoices/${blockingInvoice.invoice_id}`}
                className={buttonStyles({ variant: 'outline', zone: 'calm' })}
              >
                Open {blockingInvoice.invoice_number ?? 'the invoice'}
              </Link>
            </Card>
          )}

          {canResume && (
            <Card zone="calm" className="space-y-3 p-5 sm:p-6">
              <h2 className="text-heading font-black text-ink">When you resume</h2>
              {resume.endsOnResume ? (
                <p className="text-body">Resuming ends this schedule, because it has no invoices left to create.</p>
              ) : (
                <p className="text-body">
                  The next invoice is dated <strong className="text-ink">{formatDate(resume.nextRunDate)}</strong>.
                </p>
              )}
              <p className="text-body text-text-soft">
                {resume.skippedCount === 0
                  ? 'Nothing has been missed while it was paused.'
                  : `Skipped, not billed late: ${resume.skippedDates.map((d) => formatDate(d)).join(', ')}${
                      resume.skippedCount > resume.skippedDates.length
                        ? ` and ${resume.skippedCount - resume.skippedDates.length} more`
                        : ''
                    }.`}
              </p>
              {pausedBy === 'previous_invoice_overdue' && !resumeInfo && (
                <p className="text-body font-bold text-ink">{pausesAgainWarning}</p>
              )}
            </Card>
          )}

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

          {occurrences.length > 0 && hasEveryInvoice && (
            <Card
              zone="calm"
              role="group"
              aria-label="Money so far"
              className="space-y-4 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <h2 className="text-heading font-black text-ink">Money so far</h2>
                {fullyPaid && (
                  <span className="border-brut-thin border-ink bg-leaf px-2 py-0.5 text-caption font-extrabold text-on-leaf">
                    Paid in full
                  </span>
                )}
              </div>

              <div className="min-w-0">
                <p className="text-caption font-semibold text-text-muted">Invoiced so far</p>
                <Money
                  amountMinor={money.invoicedMinor}
                  currency={schedule.currency}
                  className="mt-1 block text-amount-m font-black sm:text-amount-l"
                />
              </div>

              {money.invoicedMinor > 0 && (
                <div className="space-y-2">
                  <div
                    role="progressbar"
                    aria-label="Share of the invoiced amount that is paid"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={paidPercent}
                    aria-valuetext={`${paidPercent}% paid`}
                    className="flex h-3 overflow-hidden border-brut-thin border-ink bg-surface-sunken"
                  >
                    <span
                      className="h-full bg-leaf"
                      style={{ width: `${paidShare * 100}%` }}
                    />
                    <span className="h-full flex-1 bg-sun" />
                  </div>

                  <p className="text-caption text-text-muted">
                    {fullyPaid
                      ? 'Every invoice in this schedule is paid.'
                      : money.paidMinor > 0
                        ? `${paidPercent}% of the invoiced amount is paid.`
                        : 'Nothing has been paid yet.'}
                  </p>
                </div>
              )}

              <dl className="border-t border-line-subtle pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3">
                  <dt className="text-body font-semibold text-text">Paid</dt>
                  <dd className="ml-auto min-w-0 text-right">
                    <Money
                      amountMinor={money.paidMinor}
                      currency={schedule.currency}
                      variant="paid"
                      className="text-amount-s"
                    />
                  </dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-line-subtle pt-3">
                  <dt className="text-body font-semibold text-text">Not yet paid</dt>
                  <dd className="ml-auto min-w-0 text-right">
                    <Money
                      amountMinor={money.unpaidMinor}
                      currency={schedule.currency}
                      className="text-amount-s"
                    />
                  </dd>
                </div>
              </dl>
            </Card>
          )}

          <Card zone="calm" className="space-y-4 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-heading font-black text-ink">Invoices from this schedule</h2>
              <span className="text-caption text-text-muted">
                {hasEveryInvoice
                  ? `${occurrenceTotal} ${occurrenceTotal === 1 ? 'invoice' : 'invoices'}`
                  : `Latest ${occurrences.length} of ${occurrenceTotal}`}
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
              <DetailRow label="Pause if overdue">
                {schedule.pause_if_previous_overdue_days
                  ? `${schedule.pause_if_previous_overdue_days} days after the due date`
                  : 'Never'}
              </DetailRow>
            </dl>
            {canEditMode && (
              <Button variant="outline" zone="calm" onClick={openOverdueRule}>
                Change overdue rule
              </Button>
            )}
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

      <Dialog open={dialog === 'overdue-rule'} onClose={closeDialog} title="Pause if the last invoice is overdue">
        <div className="space-y-4 p-4">
          <RadioGroup
            label="When the last invoice has not been paid"
            variant="cards"
            columns={2}
            name="overdue_rule"
            value={ruleOn ? 'on' : 'off'}
            options={[
              {
                value: 'off',
                label: 'Keep going',
                description: 'Bagg keeps creating invoices even if the last one is unpaid.',
              },
              {
                value: 'on',
                label: 'Pause the schedule',
                description: 'Bagg stops creating invoices until the last one is paid.',
              },
            ]}
            onChange={(value) => setRuleOn(value === 'on')}
          />
          {ruleOn && (
            <NumberField
              label="Pause after"
              suffix="days"
              min={1}
              max={365}
              step={1}
              value={ruleDays}
              onChange={(event) => setRuleDays(event.target.value)}
              hint="Counted from the last invoice's due date, while it still has a balance."
            />
          )}
          {pausedBy === 'previous_invoice_overdue' && (
            <p className="text-body text-text-soft">
              This schedule is paused because of this rule. Changing the rule does not resume it: use Resume
              afterwards.
            </p>
          )}
          {dialog === 'overdue-rule' && actionError && <Alert variant="error">{actionError}</Alert>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={closeDialog} disabled={actionLoading}>
              Cancel
            </Button>
            <Button variant="accent" onClick={() => void saveOverdueRule()} loading={actionLoading}>
              Save rule
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={dialog === 'create-next'}
        title={overdue ? 'The last invoice is overdue' : 'Create the next invoice now?'}
        onClose={closeDialog}
        onConfirm={() => void createNextInvoice(overdue !== null)}
        loading={actionLoading}
        error={actionError}
        cancelLabel="Not now"
        confirmLabel={overdue ? 'Create anyway' : 'Create draft'}
      >
        {overdue ? (
          <>
            <p>
              {overdue.invoice_number ?? 'The last invoice'} is {overdue.days_overdue} days overdue. Your rule pauses
              this schedule when the last invoice is {overdue.threshold_days} days overdue.
            </p>
            <p>Create the next one anyway? The schedule stays active.</p>
          </>
        ) : (
          <>
            <p>
              This creates the draft dated <strong className="text-ink">{formatDate(preview.periodStart)}</strong>{' '}
              ({formatDate(preview.periodStart)} to {formatDate(preview.periodEnd)}) today.
            </p>
            <p>
              The schedule then moves on to {formatDate(preview.following)}, so you will not get a second invoice
              for this period.
            </p>
            <p>
              {schedule.issue_mode !== 'auto_issue'
                ? 'It stays a draft until you issue it.'
                : preview.autoIssueOn
                  ? `Bagg will issue it on ${formatDate(preview.autoIssueOn)}, as usual. You can issue it sooner yourself.`
                  : 'That date has passed, so Bagg will not issue it automatically. You can issue it yourself.'}
            </p>
          </>
        )}
      </ConfirmDialog>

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
        <p>
          Resuming reactivates generation. Any billing periods that elapsed while paused will be skipped and will
          not be backfilled.
        </p>
        {pausedBy === 'previous_invoice_overdue' && !resumeInfo && <p>{pausesAgainWarning}</p>}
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
