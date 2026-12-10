"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";

import { BagCharacter } from "@/components/brand";
import { DocTabs } from "@/components/mobile/DocTabs";
import { Money } from "@/components/money/Money";
import { formatDate } from "@/lib/date";
import { cn } from "@/lib/cn";
import {
  Alert,
  DataTable,
  PageContainer,
  PageHeader,
  buttonStyles,
  type ColumnDef,
} from "@/components/ui";
import { describeFrequency, scheduleTotals } from "@/lib/recurring-schedule";

const API_BASE = "/api";

export interface RecurringLineItem {
  description: string;
  quantity: number;
  unit_price_minor: number;
}

export interface RecurringSchedule {
  id: string;
  workspace_id: string;
  client_id: string;
  name: string;
  currency: string;
  frequency: "daily" | "weekly" | "monthly" | "quarterly" | "yearly";
  interval: number;
  start_date: string;
  next_run_date: string;
  anchor_day: number;
  anchor_month: number;
  end_rule: "never" | "after_count" | "on_date";
  end_after_count?: number | null;
  end_date?: string | null;
  issue_mode: "draft" | "auto_issue";
  draft_lead_days: number;
  due_date_offset_days: number;
  review_reminder_days: number;
  items: RecurringLineItem[];
  discount_minor: number;
  tax_rate_percent: number;
  wht_rate_percent: number;
  deposit_percentage?: number | null;
  deposit_amount_minor?: number | null;
  payment_profile_id?: string | null;
  direct_checkout_enabled: boolean;
  notes?: string | null;
  pause_if_previous_overdue_days?: number | null;
  timezone: string;
  status: "active" | "paused" | "cancelled" | "completed";
  generated_count: number;
  paused_at?: string | null;
  pause_started_on?: string | null;
  pause_reason?: 'user' | 'previous_invoice_overdue' | 'client_missing' | null;
  resume_policy?: string | null;
  cancelled_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

interface Client {
  id: string;
  name: string;
}

const STATUS_FILTERS = [
  { value: "", label: "All" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

function statusColor(status: string) {
  switch (status) {
    case "active":
      return "bg-leaf text-on-leaf border-ink";
    case "paused":
      return "bg-sun text-on-sun border-ink";
    case "completed":
      return "bg-status-void text-status-void-fg border-line";
    case "cancelled":
      return "bg-status-late text-status-late-fg border-line";
    default:
      return "bg-surface-tint text-text-soft border-line";
  }
}

function netPayableMinor(schedule: RecurringSchedule): number {
  return scheduleTotals(schedule).netPayableMinor;
}

type SortKey = "name" | "next_run_date" | "amount";

/** Active schedules first, soonest invoice first: what is billing next. */
function defaultOrder(a: RecurringSchedule, b: RecurringSchedule): number {
  const aActive = a.status === "active" ? 0 : 1;
  const bActive = b.status === "active" ? 0 : 1;
  if (aActive !== bActive) return aActive - bActive;
  if (a.next_run_date !== b.next_run_date) {
    return a.next_run_date < b.next_run_date ? -1 : 1;
  }
  return a.name.localeCompare(b.name);
}

export default function RecurringInvoicesPage() {
  const [schedules, setSchedules] = useState<RecurringSchedule[]>([]);
  const [clients, setClients] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [sortBy, setSortBy] = useState<SortKey | undefined>(undefined);
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [selectedStatus, setSelectedStatus] = useState("");

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadData() {
      setLoading(true);
      setError(null);

      try {
        const queryParams = new URLSearchParams();
        if (selectedStatus) queryParams.set("status", selectedStatus);
        queryParams.set("limit", "50");

        const [schedulesRes, clientsRes] = await Promise.all([
          fetch(`${API_BASE}/recurring-invoices?${queryParams.toString()}`, {
            credentials: "include",
          }),
          fetch(`${API_BASE}/clients`, {
            credentials: "include",
          }),
        ]);

        if (!schedulesRes.ok) {
          throw new Error("Failed to load recurring invoice schedules");
        }

        const schedulesPayload = await schedulesRes.json();
        const schedulesData: RecurringSchedule[] = await schedulesPayload.items;

        if (!Array.isArray(schedulesData)) {
          throw new Error("Failed to load recurring invoice schedules");
        }

        let clientMap: Record<string, string> = {};
        if (clientsRes.ok) {
          const clientsData = await clientsRes.json();
          const items: Client[] = Array.isArray(clientsData)
            ? clientsData
            : clientsData.items || [];
          clientMap = items.reduce(
            (acc, c) => {
              acc[c.id] = c.name;
              return acc;
            },
            {} as Record<string, string>,
          );
        }

        if (!cancelled) {
          setSchedules(schedulesData);
          setTotal(
            typeof schedulesPayload.total === "number"
              ? schedulesPayload.total
              : schedulesData.length,
          );
          setClients(clientMap);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "An unexpected error occurred",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadData();

    return () => {
      cancelled = true;
    };
  }, [selectedStatus, reloadKey]);

  const sortedSchedules = useMemo(() => {
    const rows = [...schedules];
    if (!sortBy) return rows.sort(defaultOrder);

    const direction = sortOrder === "asc" ? 1 : -1;
    return rows.sort((a, b) => {
      if (sortBy === "name") return direction * a.name.localeCompare(b.name);
      if (sortBy === "amount") {
        return direction * (netPayableMinor(a) - netPayableMinor(b));
      }
      // Only active schedules have a next invoice; the rest always sort last.
      const aHas = a.status === "active";
      const bHas = b.status === "active";
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (a.next_run_date === b.next_run_date) return 0;
      return direction * (a.next_run_date < b.next_run_date ? -1 : 1);
    });
  }, [schedules, sortBy, sortOrder]);

  function handleSort(key: string) {
    const next = key as SortKey;
    if (sortBy === next) {
      setSortOrder((order) => (order === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(next);
      setSortOrder("asc");
    }
  }

  const clientName = (schedule: RecurringSchedule) =>
    clients[schedule.client_id] || "Client";

  const nextInvoice = (schedule: RecurringSchedule) =>
    schedule.status === "active" ? (
      formatDate(schedule.next_run_date)
    ) : (
      <span className="text-text-muted" aria-label="No next invoice">
        —
      </span>
    );

  const statusPill = (schedule: RecurringSchedule) => (
    <span
      className={cn(
        "inline-flex rounded-full border px-2 py-0.5 text-[11px] font-black uppercase tracking-wider",
        statusColor(schedule.status),
      )}
    >
      {schedule.status}
    </span>
  );

  const columns: ColumnDef<RecurringSchedule>[] = [
    {
      key: "name",
      header: "Schedule",
      sortable: true,
      linkToRow: true,
      render: (schedule) => (
        <>
          <span className="block font-black text-ink">{schedule.name}</span>
          <span className="block text-caption text-text-soft">
            {clientName(schedule)}
          </span>
        </>
      ),
    },
    {
      key: "frequency",
      header: "Repeats",
      render: (schedule) => describeFrequency(schedule.frequency, schedule.interval),
    },
    {
      key: "next_run_date",
      header: "Next invoice",
      sortable: true,
      render: nextInvoice,
    },
    {
      key: "amount",
      header: "Per invoice",
      align: "right",
      sortable: true,
      render: (schedule) => (
        <Money
          amountMinor={netPayableMinor(schedule)}
          currency={schedule.currency}
          className="font-black text-ink"
        />
      ),
    },
    { key: "status", header: "Status", render: statusPill },
  ];

  const renderMobileCard = (schedule: RecurringSchedule) => (
    <div className="border-brut border-ink bg-surface p-4 shadow-brut-sm">
      <div className="flex items-start justify-between gap-3">
        <Link
          href={`/recurring-invoices/${schedule.id}`}
          className="min-w-0 font-black text-ink"
        >
          {schedule.name}
        </Link>
        {statusPill(schedule)}
      </div>
      <p className="mt-0.5 text-caption text-text-soft">
        {clientName(schedule)} · {describeFrequency(schedule.frequency, schedule.interval)}
      </p>
      <div className="mt-3 flex items-end justify-between gap-3 border-t border-line pt-3">
        <div>
          <p className="text-caption text-text-soft">Next invoice</p>
          <p className="font-bold text-ink">{nextInvoice(schedule)}</p>
        </div>
        <div className="text-right">
          <Money
            amountMinor={netPayableMinor(schedule)}
            currency={schedule.currency}
            className="text-title font-black text-ink"
          />
          <p className="text-caption text-text-muted">per invoice</p>
        </div>
      </div>
    </div>
  );

  const emptyState = selectedStatus ? (
    <p className="px-6 py-12 text-center text-body text-text-muted">
      No {selectedStatus} schedules.
    </p>
  ) : (
    <div className="p-12 text-center">
      <BagCharacter size={80} mood="happy" className="mx-auto mb-4" decorative />
      <h3 className="text-heading font-black text-ink">
        No recurring schedules yet
      </h3>
      <p className="mx-auto mt-1 max-w-sm text-body text-text-soft">
        Set up a recurring schedule once and Bagg will create drafts ready for
        your review before each invoice date.
      </p>
      <div className="mt-6">
        <Link
          href="/recurring-invoices/new"
          className={buttonStyles({ variant: "accent" })}
        >
          <Plus className="h-4 w-4" /> Create first schedule
        </Link>
      </div>
    </div>
  );

  return (
    <PageContainer width="list">
      {/* Header */}
      <PageHeader
        eyebrow="Documents"
        title="Recurring invoices"
        description="Automate ongoing invoices with scheduled generation and draft lead times."
        actions={
          <Link
            href="/recurring-invoices/new"
            className={cn(
              buttonStyles({ variant: "accent" }),
              "hidden sm:inline-flex",
            )}
          >
            <Plus aria-hidden className="h-4 w-4" />
            New schedule
          </Link>
        }
      />

      {/* Mobile document navigation */}
      <DocTabs className="mt-5" />

      {/* Filters */}
      <div className="mt-5 flex flex-wrap items-center gap-2 border-b border-line pb-4">
        {STATUS_FILTERS.map((f) => {
          const active = selectedStatus === f.value;
          return (
            <button
              key={f.value}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedStatus(f.value)}
              className={cn(
                "min-h-10 rounded-full border-brut-thin border-ink px-3.5 py-1.5 text-caption font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mango",
                active
                  ? "bg-sun text-on-sun shadow-brut-sm"
                  : "bg-surface text-text-soft hover:bg-surface-tint",
              )}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      <div className="mt-5">
        <DataTable
          caption="Recurring invoice schedules"
          columns={columns}
          rows={sortedSchedules}
          getRowKey={(schedule) => schedule.id}
          getRowHref={(schedule) => `/recurring-invoices/${schedule.id}`}
          rowLabel={(schedule) => `Open ${schedule.name}`}
          loading={loading}
          errorState={
            error ? (
              <Alert
                variant="error"
                action={
                  <button
                    type="button"
                    onClick={() => setReloadKey((k) => k + 1)}
                    className="font-bold underline underline-offset-4"
                  >
                    Retry
                  </button>
                }
              >
                {error}
              </Alert>
            ) : undefined
          }
          emptyState={emptyState}
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSort={handleSort}
          renderMobileCard={renderMobileCard}
        />
        {!loading && !error && total > schedules.length && (
          <p className="mt-3 text-caption text-text-soft">
            Showing the first {schedules.length} of {total} schedules. Filter by
            status to narrow them down.
          </p>
        )}
      </div>
    </PageContainer>
  );
}
