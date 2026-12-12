'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/Toast';
import { useQuoteDetail } from '@/hooks/useQuoteDetail';
import { todayIso } from '@/lib/date';
import {
  convertQuote,
  issueQuote,
  prepareQuoteLink,
  prepareQuoteWhatsApp,
  saveQuote,
} from '@/lib/quote-api';
import {
  DEFAULT_REVISION_REASON,
  canStartRevision,
  isEditableDraft,
  newDraftItem,
  quoteToForm,
  validateQuoteForm,
  type DraftItem,
  type QuoteDetail,
  type QuoteForm,
} from '@/lib/quote-detail';
import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowSquareOut,
  CheckCircle,
  CircleNotch,
  Clock,
  Copy,
  DownloadSimple,
  FileText,
  PaperPlaneTilt,
  Pencil,
  Plus,
  
} from '@phosphor-icons/react';
import { DocumentComments } from "@/components/comments/DocumentComments";
import { EngagementIcon } from '@/components/engagements/EngagementBadge';
import { QuoteMobileSummary } from '@/components/mobile/QuoteMobileSummary';
import { Money } from '@/components/money/Money';
import { StatusPill } from '@/components/status';
import { UpgradeModal } from '@/components/billing';
import {
  Alert,
  BaggSelect,
  Button,
  Card,
  DateField,
  DetailHeader,
  Dialog,
  ErrorState,
  FormActions,
  FormGrid,
  FormSection,
  MoneyField,
  NumberField,
  StickyFormActions,
  TextArea,
  TextField,
  buttonStyles,
} from '@/components/ui';
import type {
  DetailHeaderAction,
  DetailHeaderMenuGroup,
} from '@/components/ui';
import { DocumentPdfAction } from '@/components/documents/DocumentPdfAction';
import { useCurrentBreadcrumb } from '@/components/navigation/BreadcrumbContext';
import { formatDate } from '@/lib/date';
import { listEngagements, type Engagement } from '@/lib/expenses-api';
import { BackLink } from '@/components/navigation/BackLink';

const API_BASE = '/api';

const SUPPORTED_CURRENCIES = [
  { code: 'NGN', label: 'NGN · Nigerian naira' },
  { code: 'USD', label: 'USD · US dollar' },
  { code: 'GBP', label: 'GBP · British pound' },
  { code: 'EUR', label: 'EUR · Euro' },
  { code: 'GHS', label: 'GHS · Ghanaian cedi' },
  { code: 'KES', label: 'KES · Kenyan shilling' },
  { code: 'ZAR', label: 'ZAR · South African rand' },
];


type Notice = { kind: 'success' | 'error'; message: string };

export default function QuoteDetailPage() {
  const params = useParams();
  const quoteId = params?.id as string;

  const {
    quote,
    revisions,
    loading,
    error: pageError,
    reload: loadQuote,
    setQuote,
  } = useQuoteDetail(quoteId);
  const [notice, setNotice] = useState<Notice | null>(null);
  const { toast } = useToast();

  // Success notices become toasts so they survive a router.push() (for
  // example after converting to an invoice). Errors stay inline.
  useEffect(() => {
    if (notice?.kind === 'success') {
      toast({ tone: 'success', title: notice.message });
      setNotice(null);
    }
  }, [notice, toast]);

  const [editing, setEditing] = useState(false);
  const [revisionMode, setRevisionMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [sending, setSending] = useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  const router = useRouter();
  const [showApproveDialog, setShowApproveDialog] = useState(false);
  const [converting, setConverting] = useState(false);
  const [clients, setClients] = useState<Array<{ id: string; name: string }>>([]);

  // The engagement an accepted quote created (found through the quote id).
  const [engagement, setEngagement] = useState<Engagement | null>(null);
  const acceptedQuoteId = quote?.accepted_at ? quote.id : null;
  useEffect(() => {
    if (!acceptedQuoteId) {
      setEngagement(null);
      return;
    }
    let cancelled = false;
    listEngagements(acceptedQuoteId)
      .then((list) => {
        if (!cancelled) setEngagement(list[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setEngagement(null);
      });
    return () => {
      cancelled = true;
    };
  }, [acceptedQuoteId]);

  useEffect(() => {
    fetch(`${API_BASE}/clients`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : []))
      .then((data: Array<{ id: string; name: string }>) => setClients(data))
      .catch(() => {});
  }, []);

  const handleConvert = async () => {
    if (!quote) return;
    try {
      setConverting(true);
      setNotice(null);
      const invoice = await convertQuote(quote.id);
      setNotice({
        kind: 'success',
        message: `Quote ${quote.quote_number} converted to invoice ${invoice.invoice_number}.`,
      });
      router.push(`/invoices/${invoice.id}`);
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not convert this quote to an invoice.',
      });
    } finally {
      setConverting(false);
    }
  };

  const [revisionReason, setRevisionReason] = useState(DEFAULT_REVISION_REASON);

  const [clientId, setClientId] = useState('');
  const [currency, setCurrency] = useState('NGN');
  const [issueDate, setIssueDate] = useState(todayIso());
  const [expiresAt, setExpiresAt] = useState('');
  const [discount, setDiscount] = useState('0.00');
  const [taxRate, setTaxRate] = useState('0');
  const [whtRate, setWhtRate] = useState('0');
  const [depositPercentage, setDepositPercentage] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);

  const { setCurrentLabel } = useCurrentBreadcrumb();

  useEffect(() => {
    setCurrentLabel(quote?.quote_number ?? null);

    return () => setCurrentLabel(null);
  }, [quote?.quote_number, setCurrentLabel]);

  const populateForm = useCallback((data: QuoteDetail) => {
    const form = quoteToForm(data);

    setClientId(form.clientId);
    setCurrency(form.currency);
    setIssueDate(form.issueDate);
    setExpiresAt(form.expiresAt);
    setDiscount(form.discount);
    setTaxRate(form.taxRate);
    setWhtRate(form.whtRate);
    setDepositPercentage(form.depositPercentage);
    setNotes(form.notes);
    setItems(form.items);
  }, []);

  // Fill the form from the quote, but never while it is being edited: a
  // background refresh (coming back to the tab, say) must not wipe the
  // changes someone is in the middle of typing.
  useEffect(() => {
    if (quote && !editing) populateForm(quote);
  }, [quote, editing, populateForm]);

  const resetForm = () => {
    if (quote) populateForm(quote);
    setEditing(false);
    setRevisionMode(false);
    setRevisionReason(DEFAULT_REVISION_REASON);
  };

  const updateItem = (
    index: number,
    field: keyof DraftItem,
    value: string,
  ) => {
    setItems((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    );
  };

  const addItem = () => {
    setItems((current) => [
      ...current,
      newDraftItem(),
    ]);
  };

  const removeItem = (index: number) => {
    setItems((current) => current.filter((_, itemIndex) => itemIndex !== index));
  };

  const form: QuoteForm = {
    clientId,
    currency,
    issueDate,
    expiresAt,
    discount,
    taxRate,
    whtRate,
    depositPercentage,
    notes,
    items,
  };

  const handleSave = async () => {
    if (!quote) return;

    const validationError = validateQuoteForm(form);
    if (validationError) {
      setNotice({ kind: 'error', message: validationError });
      return;
    }

    try {
      setSaving(true);
      setNotice(null);

      const updated = await saveQuote(
        quote.id,
        form,
        revisionMode ? { reason: revisionReason } : undefined,
      );

      setQuote(updated);
      setEditing(false);
      setRevisionMode(false);
      setNotice({
        kind: 'success',
        message: revisionMode
          ? `Revision created for quote ${updated.quote_number}. Review it before issuing.`
          : 'Draft quote saved.',
      });
      await loadQuote();
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not save the quote.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleIssue = async () => {
    if (!quote) return;

    try {
      setIssuing(true);
      setNotice(null);

      await issueQuote(quote.id);

      setNotice({
        kind: 'success',
        message: 'Quote issued. It has not been sent to the client.',
      });
      await loadQuote();
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not issue this quote.',
      });
    } finally {
      setIssuing(false);
    }
  };

  const handleSend = async () => {
    if (!quote) return;

    try {
      setSending(true);
      setNotice(null);

      const outcome = await prepareQuoteLink(quote.id);

      if (outcome.kind === 'upgrade_required') {
        setShowUpgradeModal(true);
        return;
      }

      const shareUrl = outcome.result.share_url || quote.share_url;

      if (shareUrl && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
        setNotice({
          kind: 'success',
          message: 'Quote link copied. Share it with your client.',
        });
      } else {
        setNotice({
          kind: 'success',
          message: 'Quote prepared for sharing.',
        });
      }

      await loadQuote();
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        message:
          error instanceof Error ? error.message : 'Could not prepare the quote for sharing.',
      });
    } finally {
      setSending(false);
    }
  };

  const handleShareWhatsApp = async () => {
    if (!quote) return;
    try {
      setSending(true);
      setNotice(null);

      const outcome = await prepareQuoteWhatsApp(quote.id);

      if (outcome.kind === 'upgrade_required') {
        setShowUpgradeModal(true);
        return;
      }

      if (outcome.result.whatsapp_share_url) window.open(outcome.result.whatsapp_share_url, '_blank');
      else await copyPublicLink();
      await loadQuote();
    } catch (error: unknown) {
      setNotice({ kind: 'error', message: error instanceof Error ? error.message : 'Could not share the quote.' });
    } finally {
      setSending(false);
    }
  };

  const copyPublicLink = async () => {
    if (!quote?.share_token) return;
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/q/${quote.share_token}`,
      );
      setNotice({ kind: 'success', message: 'Client quote link copied.' });
    } catch {
      setNotice({ kind: 'error', message: 'Could not copy the client link.' });
    }
  };

  if (loading) {
    return (
      <div role="status" className="flex justify-center py-20 text-text-muted">
        <CircleNotch aria-hidden className="h-7 w-7 animate-spin" />
        <span className="sr-only">Loading quote</span>
      </div>
    );
  }

  if (pageError || !quote) {
    return (
      <div className="space-y-4 p-4 sm:p-6 lg:p-8">
        <ErrorState
          title="Quote unavailable"
          description={pageError || 'This quote could not be found.'}
          onRetry={() => void loadQuote()}
          retryLabel="Try again"
          action={
            <Link
              href="/quotes"
              className={buttonStyles({ variant: 'outline' })}
            >
              <ArrowLeft aria-hidden className="h-4 w-4" />
              Back to quotes
            </Link>
          }
        />
      </div>
    );
  }

  const editable = isEditableDraft(quote);
  const displayStatus = quote.effective_status || quote.status;
  const publicUrl = quote.share_token
    ? `${typeof window !== 'undefined' ? window.location.origin : ''}/q/${quote.share_token}`
    : null;

  const shareable = ['issued', 'sent', 'viewed'].includes(quote.status);
  const canCopyShareLink = [
    'issued',
    'sent',
    'viewed',
    'review_requested',
  ].includes(quote.status);

  const startRevision = () => {
    populateForm(quote);
    setRevisionMode(true);
    setEditing(true);
  };

  const primaryAction: DetailHeaderAction | undefined = editing
    ? undefined
    : editable
      ? {
          label: 'Approve & issue',
          icon: <CheckCircle aria-hidden className="h-4 w-4" />,
          onClick: () => setShowApproveDialog(true),
        }
      : quote.status === 'review_requested' && canStartRevision(quote)
        ? {
            label: 'Create revision',
            icon: <ArrowCounterClockwise aria-hidden className="h-4 w-4" />,
            onClick: startRevision,
          }
        : shareable
          ? {
              label: 'Share quote',
              icon: <PaperPlaneTilt aria-hidden className="h-4 w-4" />,
              loading: sending,
              onClick: () => void handleShareWhatsApp(),
            }
          : quote.status === 'accepted'
            ? {
                label: 'Convert to invoice',
                loading: converting,
                onClick: () => void handleConvert(),
              }
            : quote.status === 'declined' && canStartRevision(quote)
              ? {
                  label: 'Create revision',
                  icon: (
                    <ArrowCounterClockwise aria-hidden className="h-4 w-4" />
                  ),
                  onClick: startRevision,
                }
              : quote.status === 'converted' && quote.invoice_id
                ? {
                    label: 'View invoice',
                    href: `/invoices/${quote.invoice_id}`,
                  }
                : undefined;

  const secondaryAction: DetailHeaderAction | undefined =
    canCopyShareLink && !editing
      ? {
          label: 'Copy share link',
          icon: <PaperPlaneTilt aria-hidden className="h-4 w-4" />,
          loading: sending,
          onClick: () => void handleSend(),
        }
      : undefined;

  const quoteMenuGroups: DetailHeaderMenuGroup[] = [];

  if (!editing) {
    const editActions: DetailHeaderAction[] = [];

    if (editable) {
      editActions.push({
        label: 'Edit draft',
        icon: <Pencil aria-hidden className="h-4 w-4" />,
        onClick: () => setEditing(true),
      });
    }

    if (canStartRevision(quote) && primaryAction?.label !== 'Create revision') {
      editActions.push({
        label: 'Create revision',
        icon: <ArrowCounterClockwise aria-hidden className="h-4 w-4" />,
        onClick: startRevision,
      });
    }

    if (editActions.length > 0) {
      quoteMenuGroups.push({ label: 'Edit', actions: editActions });
    }

    if (publicUrl) {
      const shareActions: DetailHeaderAction[] = [];

      if (!canCopyShareLink) {
        shareActions.push({
          label: 'Copy client link',
          icon: <Copy aria-hidden className="h-4 w-4" />,
          onClick: () => void copyPublicLink(),
          closeOnSelect: false,
        });
      }

      shareActions.push({
        label: 'Preview as client',
        icon: <ArrowSquareOut aria-hidden className="h-4 w-4" />,
        href: publicUrl,
        external: true,
      });

      quoteMenuGroups.push({ label: 'Share', actions: shareActions });
    }

    if (quote.status !== 'draft') {
      quoteMenuGroups.push({
        label: 'Document',
        content: (
          <DocumentPdfAction
            documentType="quote"
            sourceId={quote.id}
            issued
            className="px-1 pb-1"
          />
        ),
      });
    }
  }

  return (
      <main className="w-full space-y-6 p-4 pb-32 sm:p-6 sm:pb-6 lg:p-8">
        {notice?.kind === 'error' && (
            <Alert
                variant="error"
                dismissible
                onDismiss={() => setNotice(null)}
            >
              {notice.message}
            </Alert>
        )}

      <DetailHeader
        backHref="/quotes"
        backLabel="Quotes"
        eyebrow="Quote"
        title={
          <>
            {quote.quote_number}
            <span className="text-body text-text-soft">v{quote.version}</span>
          </>
        }
        description={
          <span className="hidden sm:block">
            {quote.client_name || 'Client'} · Created{' '}
            {formatDate(quote.created_at)}
          </span>
        }
        metadata={<StatusPill status={displayStatus} />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        menuLabel="quote"
        menuGroups={quoteMenuGroups}
      />

        {!editing && (
            <QuoteMobileSummary
                clientName={quote.client_name}
                currency={quote.currency}
                netPayableMinor={quote.net_payable_minor}
                depositMinor={quote.deposit_amount_minor}
                depositPercent={quote.deposit_percentage}
                expiresAt={quote.expires_at}
                expired={quote.is_expired}
            />
        )}

        {editing ? (
        <div className="space-y-5">
          {revisionMode ? (
            <FormSection
              title="Revision"
              description="The existing issued version must remain unchanged. The revision will require review and issuance before it can be shared."
            >
              <TextField
                label="Reason for revision"
                required
                maxLength={500}
                value={revisionReason}
                onChange={(event) => setRevisionReason(event.target.value)}
              />
            </FormSection>
          ) : (
            <Alert variant="info">
              Only draft quotes can be edited in place. Issued quotes must be
              revised so the client can see what changed.
            </Alert>
          )}

          <FormSection
            title="Client and dates"
            description="Who this quote is for and how long the offer stands."
          >
            <FormGrid>
              <BaggSelect
                label="Client"
                required
                value={clientId}
                onChange={setClientId}
                options={clients.map((c) => ({ value: c.id, label: c.name }))}
              />

              <BaggSelect
                label="Currency"
                required
                value={currency}
                onChange={setCurrency}
                options={SUPPORTED_CURRENCIES.map((c) => ({
                  value: c.code,
                  label: c.label,
                }))}
              />

              <DateField
                label="Issue date"
                required
                value={issueDate}
                onChange={(event) => setIssueDate(event.target.value)}
              />

              <DateField
                label="Expiry date"
                required
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </FormGrid>
          </FormSection>

          <FormSection
            title="Pricing"
            description="Adjustments applied to the line items before tax."
          >
            <MoneyField
              label="Discount amount"
              currency={currency}
              hint="Enter the amount in the selected currency."
              value={discount}
              onChange={setDiscount}
            />

            <FormGrid>
              <NumberField
                label="Tax rate"
                suffix="%"
                min={0}
                max={100}
                step="0.01"
                value={taxRate}
                onChange={(event) => setTaxRate(event.target.value)}
              />

              <NumberField
                label="Withholding tax rate"
                suffix="%"
                min={0}
                max={100}
                step="0.01"
                value={whtRate}
                onChange={(event) => setWhtRate(event.target.value)}
              />

              <NumberField
                label="Deposit"
                suffix="%"
                optional
                min={0}
                max={100}
                step="0.01"
                hint="Leave blank if no deposit applies."
                value={depositPercentage}
                onChange={(event) =>
                  setDepositPercentage(event.target.value)
                }
              />
            </FormGrid>
          </FormSection>

          <FormSection
            title="Items"
            description="What you're quoting for. Add one row per service or product."
            action={
              <Button variant="outline" zone="calm" onClick={addItem}>
                <Plus aria-hidden className="h-4 w-4" />
                Add item
              </Button>
            }
          >
            <div className="space-y-3">
              {items.map((item, index) => (
                <div
                  key={item._key}
                  className="grid gap-3 border-brut-thin border-ink bg-surface-sunken p-3 sm:grid-cols-[minmax(0,1fr)_96px_150px_auto]"
                >
                  <TextField
                    label={`Description ${index + 1}`}
                    required
                    value={item.description}
                    onChange={(event) =>
                      updateItem(index, 'description', event.target.value)
                    }
                  />

                  <NumberField
                    label="Quantity"
                    required
                    min={1}
                    step="1"
                    value={item.quantity}
                    onChange={(event) =>
                      updateItem(index, 'quantity', event.target.value)
                    }
                  />

                  <MoneyField
                    label="Unit price"
                    required
                    currency={currency}
                    value={item.unit_price}
                    onChange={(value) =>
                      updateItem(index, 'unit_price', value)
                    }
                  />

                  <div className="flex items-end">
                    <Button
                      variant="outline"
                      zone="calm"
                      disabled={items.length <= 1}
                      onClick={() => removeItem(index)}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </FormSection>

          <FormSection
            title="Notes"
            description="Optional context shown to your client on the quote."
          >
            <TextArea
              label="Note for your client"
              optional
              rows={4}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </FormSection>

          <StickyFormActions>
            <FormActions divider={false}>
              <Button
                variant="outline"
                zone="calm"
                disabled={saving}
                onClick={resetForm}
              >
                Cancel
              </Button>
              <Button
                zone="calm"
                loading={saving}
                onClick={() => void handleSave()}
              >
                {revisionMode ? 'Save revision draft' : 'Save draft'}
              </Button>
            </FormActions>
          </StickyFormActions>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]">
          <div className="min-w-0 space-y-6">
            <Card zone="calm" className="min-w-0 space-y-4 p-4 sm:p-6">
              <div className="flex items-center gap-2">
                <FileText aria-hidden className="h-5 w-5" />
                <h2 className="text-heading">Commercial terms</h2>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-label text-text-soft">Client</p>
                  <p className="mt-1 text-body font-semibold">{quote.client_name || '—'}</p>
                  <p className="text-body text-text-soft">{quote.client_email || 'No email recorded'}</p>
                </div>
                <div>
                  <p className="text-label text-text-soft">Validity</p>
                  <p className="mt-1 text-body">{formatDate(quote.issue_date)} – {formatDate(quote.expires_at)}</p>
                </div>
              </div>
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-body">
                  <thead>
                    <tr className="border-b border-border text-text-soft">
                      <th className="py-3 pr-3 font-medium">Description</th>
                      <th className="px-3 py-3 text-right font-medium">Qty</th>
                      <th className="px-3 py-3 text-right font-medium">Unit price</th>
                      <th className="py-3 pl-3 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quote.items.map((item) => (
                      <tr key={item.id} className="border-b border-border last:border-0">
                        <td className="py-3 pr-3">{item.description}</td>
                        <td className="px-3 py-3 text-right">{item.quantity}</td>
                        <td className="px-3 py-3 text-right">
                          <Money amountMinor={item.unit_price_minor} currency={quote.currency} />
                        </td>
                        <td className="py-3 pl-3 text-right font-semibold">
                          <Money amountMinor={item.total_minor} currency={quote.currency} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="ml-auto max-w-sm space-y-3 border-t border-border pt-4">
                <div className="flex justify-between gap-4">
                  <span className="text-text-soft">Subtotal</span>
                  <Money amountMinor={quote.subtotal_minor} currency={quote.currency} />
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-text-soft">Discount</span>
                  <Money amountMinor={quote.discount_minor} currency={quote.currency} />
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-text-soft">Tax ({quote.tax_rate_percent}%)</span>
                  <Money amountMinor={quote.tax_minor} currency={quote.currency} />
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-text-soft">Withholding tax ({quote.wht_rate_percent}%)</span>
                  <Money amountMinor={quote.wht_minor} currency={quote.currency} />
                </div>
                <div className="flex justify-between gap-4 border-t border-border pt-3 text-heading">
                  <span>Total</span>
                  <Money amountMinor={quote.total_minor} currency={quote.currency} />
                </div>
                <div className="flex justify-between gap-4 font-semibold">
                  <span>Net payable</span>
                  <Money amountMinor={quote.net_payable_minor} currency={quote.currency} />
                </div>
                {quote.deposit_amount_minor != null && (
                  <div className="flex justify-between gap-4">
                    <span className="text-text-soft">
                      Deposit{quote.deposit_percentage != null ? ` (${quote.deposit_percentage}%)` : ''}
                    </span>
                    <Money amountMinor={quote.deposit_amount_minor} currency={quote.currency} />
                  </div>
                )}
              </div>
              {quote.notes && (
                <div className="border-t border-border pt-4">
                  <h3 className="text-label text-text-soft">Notes</h3>
                  <p className="mt-2 whitespace-pre-wrap text-body">{quote.notes}</p>
                </div>
              )}
            </Card>

            <Card zone="calm" className="space-y-4 p-4 sm:p-6">
              <h2 className="text-heading">Version history</h2>
              {revisions.length === 0 ? (
                <p className="text-body text-text-soft">
                  No previous versions recorded yet.
                </p>
              ) : (
                <ol className="space-y-4">
                  {revisions
                    .slice()
                    .sort((a, b) => b.version - a.version)
                    .map((revision) => (
                      <li key={revision.id} className="flex gap-3">
                        <div className="mt-1 rounded-full bg-surface-muted p-2">
                          <Clock aria-hidden className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap justify-between gap-2">
                            <p className="font-semibold">Version {revision.version}</p>
                            <time className="text-body text-text-soft">
                              {formatDate(revision.created_at)}
                            </time>
                          </div>
                          <p className="text-body text-text-soft">
                            {revision.revised_reason || 'Revision snapshot'}
                          </p>
                          <p className="mt-1 text-body">
                            Total: <Money amountMinor={revision.total_minor} currency={quote.currency} />
                          </p>
                        </div>
                      </li>
                    ))}
                </ol>
              )}
            </Card>

            <DocumentComments
              documentType="quote"
              documentId={quote.id}
              documentNumber={quote.quote_number}
            />
          </div>

          <aside className="min-w-0 space-y-6">
            <Card zone="calm" className="space-y-4 p-4 sm:p-6">
              <h2 className="text-heading">Client delivery</h2>
              <p className="text-body text-text-soft">
                Issuing and sending are separate actions. Only share a version after it has been issued.
              </p>
              {publicUrl ? (
                <>
                  <div className="break-all rounded-field bg-surface-muted p-3 text-body">
                    {publicUrl}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" zone="calm" onClick={() => void copyPublicLink()}>
                      <Copy aria-hidden className="h-4 w-4" />
                      Copy link
                    </Button>
                    {['issued', 'sent', 'viewed', 'review_requested'].includes(quote.status) && (
                      <a
                        href={publicUrl}
                        target="_blank"
                        rel="noreferrer"
                        className={buttonStyles({ variant: 'outline', zone: 'calm' })}
                      >
                        <ArrowSquareOut aria-hidden className="h-4 w-4" />
                        Preview
                      </a>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-body text-text-soft">
                  A client link is not available for this quote yet.
                </p>
              )}
              <dl className="space-y-3 border-t border-border pt-4 text-body">
                <div className="flex justify-between gap-3">
                  <dt className="text-text-soft">Issued</dt>
                  <dd>{quote.status === 'draft' ? 'Not yet issued' : 'Yes'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-text-soft">Sent</dt>
                  <dd>{quote.sent_at ? formatDate(quote.sent_at) : 'Not sent'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-text-soft">Viewed</dt>
                  <dd>{quote.viewed_at ? formatDate(quote.viewed_at) : 'Not viewed'}</dd>
                </div>
                {quote.email_delivery_status && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-soft">Email status</dt>
                    <dd>{quote.email_delivery_status}</dd>
                  </div>
                )}
              </dl>
            </Card>

            <Card zone="calm" className="space-y-4 p-4 sm:p-6">
              <h2 className="text-heading">Approvals and activity</h2>
              <dl className="space-y-3 text-body">
                <div className="flex justify-between gap-3">
                  <dt className="text-text-soft">Created</dt>
                  <dd>{formatDate(quote.created_at)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-text-soft">Last updated</dt>
                  <dd>{formatDate(quote.updated_at)}</dd>
                </div>
                {quote.last_revised_at && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-soft">Last revised</dt>
                    <dd>{formatDate(quote.last_revised_at)}</dd>
                  </div>
                )}
                {quote.review_requested_at && (
                  <div>
                    <dt className="text-text-soft">Client requested changes</dt>
                    <dd className="mt-1">{formatDate(quote.review_requested_at)}</dd>
                    {quote.review_reason && <dd className="mt-1">{quote.review_reason}</dd>}
                  </div>
                )}
                {quote.accepted_at && (
                  <div>
                    <dt className="text-text-soft">Accepted</dt>
                    <dd className="mt-1">
                      {formatDate(quote.accepted_at)}
                      {quote.accepted_by_name ? ` by ${quote.accepted_by_name}` : ''}
                    </dd>
                  </div>
                )}
                {quote.declined_at && (
                  <div>
                    <dt className="text-text-soft">Declined</dt>
                    <dd className="mt-1">{formatDate(quote.declined_at)}</dd>
                    {quote.decline_reason && <dd className="mt-1">{quote.decline_reason}</dd>}
                  </div>
                )}
              </dl>
            </Card>

            {quote.has_expense_policy && quote.expense_policy && (
              <Card zone="calm" className="space-y-3 p-4 sm:p-6">
                <h2 className="text-heading">Reimbursable expenses</h2>
                <p className="text-body text-text-soft">
                  Passed on at cost. These terms are part of what your client accepts.
                </p>
                <dl className="space-y-3 text-body">
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-soft">Approval needed above</dt>
                    <dd>
                      {quote.expense_policy.per_expense_threshold_minor ? (
                        <Money
                          amountMinor={quote.expense_policy.per_expense_threshold_minor}
                          currency={quote.currency}
                        />
                      ) : (
                        'Not set'
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-soft">Total expense cap</dt>
                    <dd>
                      {quote.expense_policy.total_expense_cap_minor ? (
                        <Money
                          amountMinor={quote.expense_policy.total_expense_cap_minor}
                          currency={quote.currency}
                        />
                      ) : (
                        'Not set'
                      )}
                    </dd>
                  </div>
                </dl>
              </Card>
            )}

            {engagement && (
              <Card zone="calm" className="space-y-3 p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <EngagementIcon size="sm" />
                  <h2 className="text-heading">Engagement</h2>
                </div>
                <p className="text-body">{engagement.title}</p>
                <p className="text-body text-text-soft">Created when your client accepted this quote.</p>
                <Link
                  href={`/engagements/${engagement.id}`}
                  className={buttonStyles({ variant: 'outline', zone: 'calm' })}
                >
                  Open engagement
                </Link>
              </Card>
            )}

            {quote.invoice_id && (
              <Card zone="calm" className="space-y-3 p-4 sm:p-6">
                <h2 className="text-heading">Linked invoice</h2>
                <p className="text-body">
                  {quote.invoice_number || 'Invoice number unavailable'}
                </p>
                <p className="text-body text-text-soft">
                  Status: {quote.invoice_status || 'Unknown'}
                </p>
                <Link
                  href={`/invoices/${quote.invoice_id}`}
                  className={buttonStyles({ variant: 'outline', zone: 'calm' })}
                >
                  View invoice
                </Link>
              </Card>
            )}
          </aside>
        </div>
      )}

        {quote && (
        <Dialog
          open={showApproveDialog}
          onClose={() => !issuing && setShowApproveDialog(false)}
          title="Approve and issue quote"
          description="Once approved and issued, this quote is finalized and ready to be shared with your client. Direct edits will be locked."
        >
          <div className="space-y-4">
            <div className="space-y-1 bg-surface-sunken p-3 text-body">
              <div className="flex justify-between">
                <span className="text-text-soft">Quote:</span>
                <span className="font-bold">{quote.quote_number}</span>
              </div>
              {quote.client_name && (
                <div className="flex justify-between">
                  <span className="text-text-soft">Client:</span>
                  <span className="font-bold">{quote.client_name}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-text-soft">Net payable:</span>
                <Money
                  amountMinor={quote.net_payable_minor}
                  currency={quote.currency}
                  variant="inherit"
                  className="font-extrabold text-text"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                zone="calm"
                size="lg"
                disabled={issuing}
                onClick={() => setShowApproveDialog(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                zone="calm"
                size="lg"
                loading={issuing}
                onClick={async () => {
                  await handleIssue();
                  setShowApproveDialog(false);
                }}
              >
                Confirm & issue
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      <UpgradeModal
        open={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        returnPath={`/quotes/${quote?.id || quoteId || ''}`}
      />
    </main>

  );
}
