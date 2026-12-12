'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  LoaderCircle,
  AlertTriangle,
  Plus,
  ExternalLink,
} from 'lucide-react';

import {
  Sheet,
  SheetContent,
} from '@/components/ui/sheet';

import {
  Alert,
  Button,
  Card,
  ErrorState,
  Field,
  buttonStyles,
  inputStyles,
  DataTable,
  type ColumnDef,
  Pagination,
  TableToolbar,
  EmptyState,
  PageContainer,
  PageHeader,
} from '@/components/ui';

import { StatusPill } from '@/components/status/StatusPill';
import { Money } from '@/components/money/Money';
import { formatDate, todayIso } from '@/lib/date';
import { amountDue, dueCaption } from '@/lib/invoice-display';
import { cn } from '@/lib/cn';
import { DocTabs } from '@/components/mobile/DocTabs';
import { InvoiceRow } from '@/components/mobile/InvoiceRow';
import { MoneyField } from '@/components/ui/MoneyField';
import { useDataTable } from '@/hooks/useDataTable';
import { CURRENCIES } from '@/lib/money';

const API_BASE = '/api';

interface PaymentClaim {
  id: string;
  invoice_id: string;
  amount_minor: number;
  payment_date: string;
  reference?: string | null;
  proof_file_url?: string | null;
  status: string;
  rejection_reason?: string | null;
  confirmed_at?: string | null;
  created_at: string;
}

interface Invoice {
  id: string;
  invoice_number: string;
  client_id: string;
  client_name?: string | null;
  currency: string;
  total_minor: number;
  amount_paid_minor: number;
  issue_date: string;
  due_date: string;
  status:
    | 'draft'
    | 'issued'
    | 'sent'
    | 'viewed'
    | 'payment_claimed'
    | 'partially_paid'
    | 'paid'
    | 'cancelled';
    remaining_minor: number;
  balance_due_minor: number;
  effective_status?: string | null;
  is_overdue?: boolean;
  days_overdue?: number;
  payment_state?: string;
  share_token?: string | null;
  latest_claim?: PaymentClaim | null;
  latest_receipt?: {
    id: string;
    amount_minor: number;
    receipt_number?: string | null;
    issued_at?: string | null;
    created_at?: string | null;
  } | null;
  comment_count?: number;
  created_at: string;
}

const FILTER_CHIPS = [
  { value: '', label: '₦ NGN' },
  { value: 'draft', label: 'Drafts' },
  { value: 'issued', label: 'Issued' },
  { value: 'sent', label: 'Sent' },
  { value: 'viewed', label: 'Viewed' },
  { value: 'payment_claimed', label: 'Claimed' },
  { value: 'partially_paid', label: 'Partial' },
  { value: 'paid', label: 'Paid' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

const CURRENCY_OPTIONS = [
  { value: '', label: '₦ NGN' },
  { value: 'NGN', label: 'NGN (₦)' },
  { value: 'USD', label: 'USD ($)' },
  { value: 'GBP', label: 'GBP (£)' },
  { value: 'EUR', label: 'EUR (€)' },
  { value: 'GHS', label: 'GHS (GH₵)' },
  { value: 'KES', label: 'KES (KSh)' },
  { value: 'ZAR', label: 'ZAR (R)' },
];

/**
 * Extract a useful API error message.
 */
async function getApiError(
  response: Response,
  fallback: string,
): Promise<string> {
  try {
    const data = await response.json();

    if (typeof data?.detail === 'string') {
      return data.detail;
    }

    if (Array.isArray(data?.detail)) {
      return (
        data.detail
          .map((item: { msg?: string }) => item.msg)
          .filter(Boolean)
          .join(', ') || fallback
      );
    }

    if (typeof data?.message === 'string') {
      return data.message;
    }
  } catch {
    // Response was not valid JSON.
  }

  return fallback;
}

/**
 * Only allow secure, absolute evidence URLs.
 */
function getSafeEvidenceUrl(value?: string | null): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);

    if (url.protocol !== 'https:') {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}

export default function InvoicesPage() {
  const table = useDataTable<Invoice>({
    endpoint: '/invoices',
    defaultSortBy: 'sequence_number',
    defaultSortOrder: 'desc',
    defaultPerPage: 20,
  });

  // Initialize filters from URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    ['status', 'currency'].forEach((key) => {
      const value = params.get(key);

      if (value) {
        table.setFilter(key, value);
      }
    });

    // The initialization should happen once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Payment claim review state.
  const [reviewingInvoice, setReviewingInvoice] =
    useState<Invoice | null>(null);

  const [claimsList, setClaimsList] = useState<PaymentClaim[]>([]);
  const [loadingClaims, setLoadingClaims] = useState(false);
  const [claimsLoadError, setClaimsLoadError] = useState<string | null>(null);

  // Prevent stale claim requests from overwriting a newer review.
  const claimsRequestId = useRef(0);

  const [rejectReason, setRejectReason] = useState('');
  const [showRejectInput, setShowRejectInput] = useState(false);

  const [partialAmount, setPartialAmount] = useState('');
  const [showPartialInput, setShowPartialInput] = useState(false);

  const [actionClaimId, setActionClaimId] = useState<string | null>(null);

  const [processingAction, setProcessingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  /**
   * Open the payment claim review sheet and load its claims.
   */
  const handleOpenReview = async (invoice: Invoice) => {
    const requestId = ++claimsRequestId.current;

    setReviewingInvoice(invoice);
    setClaimsList([]);
    setClaimsLoadError(null);
    setLoadingClaims(true);

    setShowRejectInput(false);
    setShowPartialInput(false);
    setActionClaimId(null);
    setRejectReason('');
    setPartialAmount('');
    setActionError(null);

    try {
      const response = await fetch(
        `${API_BASE}/invoices/${encodeURIComponent(invoice.id)}/claims`,
        {
          credentials: 'include',
          headers: {
            Accept: 'application/json',
          },
        },
      );

      if (!response.ok) {
        throw new Error(
          await getApiError(response, 'Unable to load payment claims.'),
        );
      }

      const data: unknown = await response.json();

      if (!Array.isArray(data)) {
        throw new Error('Invalid payment claims response from server.');
      }

      if (requestId !== claimsRequestId.current) {
        return;
      }

      setClaimsList(data as PaymentClaim[]);
    } catch (error) {
      if (requestId !== claimsRequestId.current) {
        return;
      }

      setClaimsLoadError(
        error instanceof Error
          ? error.message
          : 'Unable to load payment claims.',
      );
    } finally {
      if (requestId === claimsRequestId.current) {
        setLoadingClaims(false);
      }
    }
  };

  /**
   * Confirm the full claimed payment.
   */
  const handleConfirmFull = async (claimId: string) => {
    if (!reviewingInvoice || processingAction) return;

    setProcessingAction(true);
    setActionError(null);

    try {
      const response = await fetch(
        `${API_BASE}/invoices/${encodeURIComponent(reviewingInvoice.id)}/claims/${encodeURIComponent(claimId)}/confirm`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({}),
        },
      );

      if (!response.ok) {
        throw new Error(
          await getApiError(response, 'Failed to confirm payment claim.'),
        );
      }

      claimsRequestId.current += 1;
      setReviewingInvoice(null);
      await table.reload();
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Error confirming payment.',
      );
    } finally {
      setProcessingAction(false);
    }
  };

  /**
   * Confirm a partial payment.
   *
   * The amount entered is converted to minor units using the
   * shared currency configuration.
   */
  const handleConfirmPartial = async (claimId: string) => {
    if (!reviewingInvoice || processingAction) return;

    const amountValue = Number(partialAmount);

    if (!Number.isFinite(amountValue) || amountValue <= 0) {
      setActionError('Please enter a valid partial amount.');
      return;
    }

    const currencyConfig =
      CURRENCIES[reviewingInvoice.currency as keyof typeof CURRENCIES];

    if (!currencyConfig) {
      setActionError('Unsupported invoice currency.');
      return;
    }

    const minorValue = Math.round(amountValue * currencyConfig.factor);

    if (!Number.isSafeInteger(minorValue) || minorValue <= 0) {
      setActionError('The payment amount is invalid.');
      return;
    }

    const outstandingMinor = Math.max(
      0,
      reviewingInvoice.remaining_minor ??
        reviewingInvoice.balance_due_minor ??
        0,
    );

    if (minorValue > outstandingMinor) {
      setActionError(
        'The amount cannot exceed the outstanding invoice balance.',
      );
      return;
    }

    setProcessingAction(true);
    setActionError(null);

    try {
      const response = await fetch(
        `${API_BASE}/invoices/${encodeURIComponent(reviewingInvoice.id)}/claims/${encodeURIComponent(claimId)}/confirm`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({
            amount_paid_minor: minorValue,
          }),
        },
      );

      if (!response.ok) {
        throw new Error(
          await getApiError(response, 'Failed to confirm partial payment.'),
        );
      }

      claimsRequestId.current += 1;
      setReviewingInvoice(null);
      await table.reload();
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Error confirming partial payment.',
      );
    } finally {
      setProcessingAction(false);
    }
  };

  /**
   * Reject a payment claim.
   */
  const handleRejectClaim = async (claimId: string) => {
    if (!reviewingInvoice || processingAction) return;

    if (!rejectReason.trim()) {
      setActionError(
        'Please provide an explanation for rejecting this payment claim.',
      );
      return;
    }

    setProcessingAction(true);
    setActionError(null);

    try {
      const response = await fetch(
        `${API_BASE}/invoices/${encodeURIComponent(reviewingInvoice.id)}/claims/${encodeURIComponent(claimId)}/reject`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({
            rejection_reason: rejectReason.trim(),
          }),
        },
      );

      if (!response.ok) {
        throw new Error(
          await getApiError(response, 'Failed to reject payment claim.'),
        );
      }

      claimsRequestId.current += 1;
      setReviewingInvoice(null);
      await table.reload();
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Error rejecting payment claim.',
      );
    } finally {
      setProcessingAction(false);
    }
  };

  /**
   * Determine whether an invoice is overdue.
   */
  const isInvoiceOverdue = (invoice: Invoice): boolean => {
    if (typeof invoice.is_overdue === 'boolean') {
      return invoice.is_overdue;
    }

    if (['paid', 'draft', 'cancelled'].includes(invoice.status)) {
      return false;
    }

    const dueDate = new Date(invoice.due_date);

    if (Number.isNaN(dueDate.getTime())) {
      return false;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    dueDate.setHours(0, 0, 0, 0);

    return dueDate < today;
  };

  const invoices = table.data?.items ?? [];
  const overdueCount = invoices.filter(isInvoiceOverdue).length;

  /**
   * Desktop table columns.
   */
  const today = todayIso();

  const columns: ColumnDef<Invoice>[] = [
    {
      key: 'sequence_number',
      header: 'Invoice',
      align: 'left',
      sortable: true,
      linkToRow: true,
      render: (invoice) => (
        <>
          <span className="block font-black text-ink">
            {invoice.invoice_number || 'Draft'}
          </span>
          <span className="block text-caption text-text-soft">
            {invoice.client_name || 'Unnamed client'}
          </span>
        </>
      ),
    },
    {
      // Only on wide screens, so the table fits a tablet. Sorting by it still works there.
      key: 'issue_date',
      header: 'Issued',
      align: 'left',
      sortable: true,
      hideBelow: 'xl',
      cellClassName: 'whitespace-nowrap text-text-soft',
      render: (invoice) => formatDate(invoice.issue_date),
    },
    {
      key: 'due_date',
      header: 'Due',
      align: 'left',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (invoice) => {
        if (!invoice.due_date) {
          return <span className="text-text-muted">—</span>;
        }
        const overdue = isInvoiceOverdue(invoice);
        const caption = dueCaption(invoice, overdue, today);

        return (
          <>
            <span className={overdue ? 'block font-bold text-danger' : 'block'}>
              {formatDate(invoice.due_date)}
            </span>
            {caption && (
              <span
                className={
                  overdue
                    ? 'block text-caption font-bold text-danger'
                    : 'block text-caption text-text-soft'
                }
              >
                {caption}
              </span>
            )}
          </>
        );
      },
    },
    {
      // Sorts by what is still owed, not by the total shown underneath.
      key: 'amount_due',
      header: 'Amount due',
      align: 'right',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (invoice) => {
        const due = amountDue(invoice);

        return (
          <>
            <Money
              amountMinor={due.leadMinor}
              currency={invoice.currency}
              hideCurrencyCode
              className={
                due.kind === 'paid' || due.kind === 'cancelled'
                  ? 'block font-bold text-text-soft'
                  : 'block font-black text-ink'
              }
            />
            <span className="block text-caption text-text-soft">
              {due.kind === 'owed' ? (
                <>
                  of{' '}
                  <Money
                    amountMinor={due.ofMinor}
                    currency={invoice.currency}
                    hideCurrencyCode
                  />
                </>
              ) : due.kind === 'paid' ? (
                'paid in full'
              ) : due.kind === 'draft' ? (
                'not sent'
              ) : (
                'cancelled'
              )}
            </span>
          </>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      align: 'left',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (invoice) => {
        const overdue = isInvoiceOverdue(invoice);

        return (
          <div className="flex items-center gap-2">
            <StatusPill
              status={
                overdue
                  ? 'overdue'
                  : invoice.effective_status || invoice.status
              }
            />
            {invoice.latest_claim?.status === 'pending' && (
              <Button
                variant="outline"
                zone="calm"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleOpenReview(invoice);
                }}
              >
                Review payment
              </Button>
            )}
          </div>
        );
      },
    },
  ];

  /**
   * Empty state.
   */
  const hasActiveFilters =
    Boolean(table.search.trim()) ||
    Boolean(table.filters.status) ||
    Boolean(table.filters.currency);

  const emptyState = hasActiveFilters ? (
    <EmptyState
      mood="confused"
      title="No matching invoices"
      body="Try a different search or clear your filters to see more invoices."
      compact
    />
  ) : (
    <EmptyState
      mood="happy"
      title="No invoices yet"
      body="Create your first invoice and send it to your client."
      action={{
        label: 'Create invoice',
        href: '/invoices/new',
      }}
    />
  );

  /**
   * Mobile invoice card rendering.
   */
  const renderMobileCard = (invoice: Invoice) => (
    <InvoiceRow
      inv={invoice}
      overdue={isInvoiceOverdue(invoice)}
      onReview={() => void handleOpenReview(invoice)}
    />
  );

  /**
   * Main page.
   */
  return (
    <PageContainer width="list">
      {/* Header */}
      <PageHeader
        eyebrow="Documents"
        title="Invoices"
        description="Create, send and track what clients owe you."
        actions={
          <Link
            href="/invoices/new"
            className={cn(
              buttonStyles({ variant: 'accent' }),
              'hidden sm:inline-flex',
            )}
          >
            <Plus aria-hidden className="h-4 w-4" />
            New invoice
          </Link>
        }
      />

      {/* Document navigation */}
      <DocTabs className="mt-5" />

      {/* Overdue notice */}
      {overdueCount > 0 && (
        <Card
          zone="calm"
          tone="peach"
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <p className="flex items-center gap-2 text-body">
            <AlertTriangle
              aria-hidden
              className="h-4 w-4 shrink-0"
            />

            <span>
              <span className="font-extrabold">
                {overdueCount} overdue{' '}
                {overdueCount === 1 ? 'invoice' : 'invoices'} on this page.
              </span>{' '}
              A friendly nudge on WhatsApp usually gets you paid faster.
            </span>
          </p>

          {table.filters.status !== 'overdue' && (
            <Button
              variant="link"
              onClick={() => table.setFilter('status', 'overdue')}
            >
              Show overdue
            </Button>
          )}
        </Card>
      )}

      {/* Toolbar */}
      <TableToolbar
        chips={FILTER_CHIPS.map((chip) => ({
          value: chip.value,
          label: chip.label,
        }))}
        chipValue={table.filters.status || ''}
        onChipChange={(value) => table.setFilter('status', value)}
        chipLabel="Filter invoices by status"
        search={table.search}
        onSearchChange={table.setSearch}
        searchPlaceholder="Search invoice number or customer"
        filters={[
          {
            key: 'currency',
            label: 'Currency',
            value: table.filters.currency || '',
            onChange: (value) => table.setFilter('currency', value),
            options: CURRENCY_OPTIONS,
          },
        ]}
        className="mt-5"
      />

      {/* Invoice loading error */}
      {table.error && (
        <ErrorState
          title="We couldn’t load your invoices"
          description={`${table.error}. Your invoice records have not been changed.`}
          retryLabel="Try again"
          onRetry={() => void table.reload()}
        />
      )}

      {/* Invoice table */}
      {(!table.error || invoices.length > 0) && (
        <DataTable
          columns={columns}
          rows={invoices}
          getRowKey={(invoice) => invoice.id}
          loading={table.loading}
          emptyState={emptyState}
          sortBy={table.sortBy}
          sortOrder={table.sortOrder}
          onSort={table.toggleSort}
          renderMobileCard={renderMobileCard}
          caption="Invoices table"
          getRowHref={(invoice) => `/invoices/${encodeURIComponent(invoice.id)}`}
          rowLabel={(invoice) => `Open ${invoice.invoice_number || 'draft invoice'}`}
        />
      )}

      {/* Pagination */}
      {table.data && (
        <Pagination
          page={table.page}
          totalPages={table.data.total_pages}
          total={table.data.total}
          perPage={table.perPage}
          onPageChange={table.setPage}
          onPerPageChange={table.setPerPage}
        />
      )}
      
      {/* Payment claim review sheet */}
      {reviewingInvoice && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open && !processingAction) {
              claimsRequestId.current += 1;
              setLoadingClaims(false);
              setReviewingInvoice(null);
              setActionError(null);
            }
          }}
        >
          <SheetContent
            title="Review payment claim"
            className="overflow-y-auto"
          >
            <div className="space-y-5 p-4 pb-8 sm:p-6">
              {/* Invoice context */}
              <div className="border-brut border-ink bg-surface p-4">
                <p className="text-caption font-extrabold uppercase tracking-wide text-text-muted">
                  Invoice
                </p>

                <p className="mt-1 text-heading font-extrabold text-text">
                  {reviewingInvoice.invoice_number}
                </p>

                <p className="mt-1 text-body text-text-soft">
                  {reviewingInvoice.client_name || 'Unnamed client'}
                </p>

                <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line-subtle pt-3">
                  <div>
                    <p className="text-caption text-text-muted">
                      Invoice total
                    </p>
                    <p className="mt-1 font-bold tabular-nums text-text">
                      <Money
                        amountMinor={reviewingInvoice.total_minor}
                        currency={reviewingInvoice.currency}
                        variant="inherit"
                      />
                    </p>
                  </div>

                  <div>
                    <p className="text-caption text-text-muted">
                      Outstanding balance
                    </p>
                    <p className="mt-1 font-extrabold tabular-nums text-text">
                      <Money
                        amountMinor={Math.max(
                          0,
                          reviewingInvoice.remaining_minor ??
                            reviewingInvoice.balance_due_minor ??
                            0,
                        )}
                        currency={reviewingInvoice.currency}
                        variant="inherit"
                      />
                    </p>
                  </div>
                </div>
              </div>

              {/* Decision guidance */}
              <div className="flex items-start gap-3 border-brut-thin border-ink bg-peach p-3">
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-text"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-extrabold text-text">
                    Verify funds before confirming
                  </p>
                  <p className="mt-1 text-caption text-text-soft">
                    A client payment claim is not proof that funds have arrived.
                    Confirm only after checking your bank, payment provider or
                    receiving account.
                  </p>
                </div>
              </div>

              {/* Action error */}
              {actionError && (
                <Alert variant="error">
                  {actionError}
                </Alert>
              )}

              {/* Claim loading error */}
              {claimsLoadError && (
                <Alert
                  variant="error"
                  title="Could not load payment claims"
                  action={
                    <Button
                      variant="outline"
                      zone="calm"
                      loading={loadingClaims}
                      onClick={() => {
                        if (reviewingInvoice) {
                          void handleOpenReview(reviewingInvoice);
                        }
                      }}
                    >
                      Try again
                    </Button>
                  }
                >
                  {claimsLoadError}
                </Alert>
              )}

              {/* Loading */}
              {loadingClaims && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center justify-center gap-2 py-8 text-text-muted"
                >
                  <LoaderCircle
                    className="h-5 w-5 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span className="text-body">
                    Loading payment claims…
                  </span>
                </div>
              )}

              {/* Empty */}
              {!loadingClaims &&
                !claimsLoadError &&
                claimsList.length === 0 && (
                  <div className="border-brut-thin border-ink bg-surface p-5 text-center">
                    <p className="font-bold text-text">
                      No payment claims found
                    </p>
                    <p className="mt-1 text-caption text-text-muted">
                      There are no payment claims available for this invoice.
                    </p>
                  </div>
                )}

              {/* Claims */}
              {!loadingClaims &&
                !claimsLoadError &&
                claimsList.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-extrabold text-text">
                        Submitted claims
                      </h3>
                      <span className="text-caption text-text-muted">
                        {claimsList.length}{' '}
                        {claimsList.length === 1 ? 'claim' : 'claims'}
                      </span>
                    </div>

                    <ul className="space-y-3">
                      {claimsList.map((claim) => {
                        const isPending = claim.status === 'pending';
                        const formOpen = actionClaimId === claim.id;
                        const evidenceUrl = getSafeEvidenceUrl(
                          claim.proof_file_url,
                        );

                        const claimStatusLabel =
                          claim.status === 'pending'
                            ? 'Awaiting review'
                            : claim.status === 'confirmed'
                              ? 'Confirmed'
                              : claim.status === 'rejected'
                                ? 'Rejected'
                                : 'Unknown status';

                        return (
                          <li key={claim.id}>
                            <Card zone="calm" className="space-y-4">
                              {/* Amount and status */}
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                  <p className="text-caption font-semibold text-text-muted">
                                    Amount claimed
                                  </p>
                                  <p className="mt-1 text-amount-m font-extrabold tabular-nums text-text">
                                    <Money
                                      amountMinor={claim.amount_minor}
                                      currency={reviewingInvoice.currency}
                                      variant="inherit"
                                    />
                                  </p>
                                </div>

                                <StatusPill
                                  status={
                                    claim.status === 'pending'
                                      ? 'payment_claimed'
                                      : claim.status
                                  }
                                  labelOverride={claimStatusLabel}
                                />
                              </div>

                              {/* Claim information */}
                              <dl className="grid grid-cols-2 gap-4 border-t border-line-subtle pt-3">
                                <div className="min-w-0">
                                  <dt className="text-caption text-text-muted">
                                    Payment date
                                  </dt>
                                  <dd className="mt-1 text-body font-semibold text-text">
                                    {formatDate(claim.payment_date)}
                                  </dd>
                                </div>

                                <div className="min-w-0">
                                  <dt className="text-caption text-text-muted">
                                    Submitted
                                  </dt>
                                  <dd className="mt-1 text-body font-semibold text-text">
                                    {formatDate(claim.created_at)}
                                  </dd>
                                </div>

                                <div className="col-span-2 min-w-0">
                                  <dt className="text-caption text-text-muted">
                                    Payment reference
                                  </dt>
                                  <dd className="mt-1 break-all font-mono text-body text-text">
                                    {claim.reference || 'Not provided'}
                                  </dd>
                                </div>
                              </dl>

                              {/* Evidence */}
                              <div className="border-t border-line-subtle pt-3">
                                <p className="text-caption font-bold text-text-muted">
                                  Payment evidence
                                </p>

                                {evidenceUrl ? (
                                  <a
                                    href={evidenceUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mt-2 inline-flex min-h-11 items-center gap-2 font-bold text-link underline underline-offset-4 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                                  >
                                    View submitted proof
                                    <ExternalLink
                                      className="h-4 w-4"
                                      aria-hidden="true"
                                    />
                                    <span className="sr-only">
                                      (opens in a new tab)
                                    </span>
                                  </a>
                                ) : (
                                  <p className="mt-1 text-body text-text-muted">
                                    No accessible proof attachment was submitted.
                                  </p>
                                )}
                              </div>

                              {/* Rejection explanation */}
                              {claim.status === 'rejected' &&
                                claim.rejection_reason && (
                                  <div className="border-t border-line-subtle pt-3">
                                    <p className="text-caption font-bold text-text-muted">
                                      Rejection reason
                                    </p>
                                    <p className="mt-1 whitespace-pre-wrap text-body text-text">
                                      {claim.rejection_reason}
                                    </p>
                                  </div>
                                )}

                              {/* Pending claim actions */}
                              {isPending && (
                                <div className="space-y-3 border-t border-line-subtle pt-4">
                                  <Button
                                    zone="expressive"
                                    size="lg"
                                    fullWidth
                                    loading={
                                      processingAction &&
                                      actionClaimId === claim.id
                                    }
                                    disabled={processingAction}
                                    onClick={() =>
                                      void handleConfirmFull(claim.id)
                                    }
                                  >
                                    <CheckCircle2
                                      className="h-4 w-4"
                                      aria-hidden="true"
                                    />
                                    Confirm funds received
                                  </Button>

                                  <div className="grid grid-cols-2 gap-3">
                                    <Button
                                      variant="outline"
                                      zone="calm"
                                      fullWidth
                                      disabled={processingAction}
                                      onClick={() => {
                                        setActionError(null);
                                        setActionClaimId(claim.id);
                                        setShowRejectInput(false);
                                        setShowPartialInput(true);
                                        setPartialAmount('');
                                      }}
                                    >
                                      Confirm different amount
                                    </Button>

                                    <Button
                                      variant="outline"
                                      zone="calm"
                                      fullWidth
                                      disabled={processingAction}
                                      onClick={() => {
                                        setActionError(null);
                                        setActionClaimId(claim.id);
                                        setShowPartialInput(false);
                                        setShowRejectInput(true);
                                        setRejectReason('');
                                      }}
                                    >
                                      Reject claim
                                    </Button>
                                  </div>

                                  {/* Partial confirmation */}
                                  {formOpen && showPartialInput && (
                                    <div className="space-y-3 border-t border-line-subtle pt-4">
                                      <div>
                                        <h4 className="font-extrabold text-text">
                                          Confirm amount received
                                        </h4>
                                        <p className="mt-1 text-caption text-text-muted">
                                          Enter the actual amount received, not
                                          necessarily the amount the client claimed.
                                        </p>
                                      </div>

                                      <MoneyField
                                        id={`partial-${claim.id}`}
                                        label="Amount received"
                                        value={partialAmount}
                                        onChange={setPartialAmount}
                                        currency={reviewingInvoice.currency}
                                      />

                                      <div className="bg-surface-sunken p-3">
                                        <div className="flex items-center justify-between gap-3 text-caption">
                                          <span className="text-text-muted">
                                            Outstanding balance
                                          </span>
                                          <span className="font-bold tabular-nums text-text">
                                            <Money
                                              amountMinor={Math.max(
                                                0,
                                                reviewingInvoice.remaining_minor ??
                                                  reviewingInvoice.balance_due_minor ??
                                                  0,
                                              )}
                                              currency={reviewingInvoice.currency}
                                              variant="inherit"
                                            />
                                          </span>
                                        </div>
                                      </div>

                                      <div className="grid grid-cols-2 gap-3">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          zone="calm"
                                          fullWidth
                                          disabled={processingAction}
                                          onClick={() => {
                                            setShowPartialInput(false);
                                            setActionClaimId(null);
                                            setPartialAmount('');
                                            setActionError(null);
                                          }}
                                        >
                                          Cancel
                                        </Button>

                                        <Button
                                          type="button"
                                          zone="expressive"
                                          fullWidth
                                          loading={processingAction}
                                          disabled={
                                            processingAction ||
                                            !partialAmount.trim()
                                          }
                                          onClick={() =>
                                            void handleConfirmPartial(claim.id)
                                          }
                                        >
                                          Confirm amount
                                        </Button>
                                      </div>
                                    </div>
                                  )}

                                  {/* Rejection */}
                                  {formOpen && showRejectInput && (
                                    <div className="space-y-3 border-t border-line-subtle pt-4">
                                      <div>
                                        <h4 className="font-extrabold text-text">
                                          Reject payment claim
                                        </h4>
                                        <p className="mt-1 text-caption text-text-muted">
                                          Explain why the claim cannot be accepted.
                                          The client needs this information to
                                          correct the submission.
                                        </p>
                                      </div>

                                      <Field
                                        label="Reason for rejection"
                                        hint="A clear explanation helps avoid unnecessary follow-up."
                                        required
                                      >
                                        {(a11y) => (
                                          <textarea
                                            rows={3}
                                            value={rejectReason}
                                            disabled={processingAction}
                                            onChange={(event) =>
                                              setRejectReason(event.target.value)
                                            }
                                            className={cn(
                                              inputStyles,
                                              'min-h-24 py-2',
                                            )}
                                            {...a11y}
                                          />
                                        )}
                                      </Field>

                                      <div className="grid grid-cols-2 gap-3">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          zone="calm"
                                          fullWidth
                                          disabled={processingAction}
                                          onClick={() => {
                                            setShowRejectInput(false);
                                            setActionClaimId(null);
                                            setRejectReason('');
                                            setActionError(null);
                                          }}
                                        >
                                          Cancel
                                        </Button>

                                        <Button
                                          type="button"
                                          variant="danger"
                                          fullWidth
                                          loading={processingAction}
                                          disabled={
                                            processingAction ||
                                            !rejectReason.trim()
                                          }
                                          onClick={() =>
                                            void handleRejectClaim(claim.id)
                                          }
                                        >
                                          Reject claim
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </Card>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
            </div>
          </SheetContent>
        </Sheet>
      )}


      {/* Mobile floating action */}
      <div className="fixed bottom-5 right-5 z-30 sm:hidden">
        <Link
          href="/invoices/new"
          aria-label="Create invoice"
          className={cn(
            buttonStyles({
              variant: 'accent',
              size: 'lg',
            }),
            'h-14 w-14 rounded-full p-0 shadow-brut',
          )}
        >
          <Plus className="h-6 w-6" aria-hidden />
        </Link>
      </div>
    </PageContainer>
  );
}