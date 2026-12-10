
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChatDots, Plus } from '@phosphor-icons/react';

import { BagCharacter } from '@/components/brand';
import { type QuoteCardData } from '@/components/mobile/QuoteCard';
import { QuoteRow } from '@/components/mobile/QuoteRow';
import { DocTabs } from '@/components/mobile/DocTabs';
import { Money } from '@/components/money/Money';
import { StatusPill } from '@/components/status';
import { formatDate } from '@/lib/date';

import {
  Alert,
  Button,
  Card,
  Dialog,
  ErrorState,
  Field,
  Input,
  buttonStyles,
  DataTable,
  type ColumnDef,
  Pagination,
  TableToolbar,
  useToast,
} from '@/components/ui';

import { PageContainer } from '@/components/ui/PageContainer';
import { PageHeader } from '@/components/ui/PageHeader';

import { useDataTable } from '@/hooks/useDataTable';
import { cn } from '@/lib/cn';

const API_BASE = '/api';

type Notice = {
  kind: 'success' | 'error';
  text: string;
};

type DeliveryMethod = 'email' | 'whatsapp';

interface QuoteSendResult {
  detail?: string;
  message?: string;
  email_sent?: boolean;
  email_queued?: boolean;
  recipient_email?: string | null;
  whatsapp_share_url?: string | null;
}

interface QuoteConversionResult {
  id?: string;
  invoice_number: string;
}

async function responseError(
  response: Response,
  fallback: string,
): Promise<Error> {
  const body = await response.json().catch(() => ({}));

  return new Error(body.detail || body.message || fallback);
}

const QUOTE_STATUS_CHIPS = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'issued', label: 'Issued' },
  { value: 'sent', label: 'Sent' },
  { value: 'viewed', label: 'Viewed' },
  { value: 'review_requested', label: 'Changes requested' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'declined', label: 'Declined' },
  { value: 'converted', label: 'Converted' },
  { value: 'expired', label: 'Expired' },
];

export default function QuotesPage() {
  const router = useRouter();
  const { toast } = useToast();

  const table = useDataTable<QuoteCardData>({
    endpoint: '/quotes',
    defaultSortBy: 'sequence_number',
    defaultSortOrder: 'desc',
    defaultPerPage: 20,
  });

  const [sendingId, setSendingId] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [deliveryQuote, setDeliveryQuote] =
    useState<QuoteCardData | null>(null);

  const [deliveryEmail, setDeliveryEmail] = useState('');
  const [deliveryBusy, setDeliveryBusy] = useState(false);

  useEffect(() => {
    const status = new URLSearchParams(window.location.search).get('status');

    if (status) {
      table.setFilter('status', status);
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openDeliveryDialog = (quote: QuoteCardData) => {
    setNotice(null);
    setDeliveryQuote(quote);
    setDeliveryEmail(quote.client_email?.trim() || '');
  };

  const closeDeliveryDialog = () => {
    if (deliveryBusy) return;

    setDeliveryQuote(null);
    setDeliveryEmail('');
  };

  const handleDeliverQuote = async (method: DeliveryMethod) => {
    if (!deliveryQuote || deliveryBusy) return;

    const quote = deliveryQuote;
    const email = deliveryEmail.trim();

    // Validate email before making any API requests.
    if (method === 'email') {
      if (!email) {
        setNotice({
          kind: 'error',
          text: 'Enter the client email address, or choose WhatsApp.',
        });
        return;
      }

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setNotice({
          kind: 'error',
          text: 'Enter a valid email address.',
        });
        return;
      }
    }

    // Open synchronously during the click event to reduce popup blocking.
    const whatsappTab =
      method === 'whatsapp'
        ? window.open('about:blank', '_blank')
        : null;

    try {
      setDeliveryBusy(true);
      setSendingId(quote.id);
      setNotice(null);

      // Persist a newly entered email before asking the backend to send.
      // This preserves the P15-02 correction.
      if (
        method === 'email' &&
        email !== (quote.client_email || '').trim()
      ) {
        const clientResponse = await fetch(
          `${API_BASE}/clients/${quote.client_id}`,
          {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
            },
            credentials: 'include',
            body: JSON.stringify({ email }),
          },
        );

        if (!clientResponse.ok) {
          throw await responseError(
            clientResponse,
            'Could not save the client email address.',
          );
        }
      }

      // Request quote delivery.
      const response = await fetch(
        `${API_BASE}/quotes/${quote.id}/send`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({
            send_email: method === 'email',
          }),
        },
      );

      const result = (await response
        .json()
        .catch(() => ({}))) as QuoteSendResult;

      if (!response.ok) {
        throw new Error(
          result.detail ||
            result.message ||
            'Could not deliver this quote.',
        );
      }

      if (method === 'email') {
        // Do not report success unless the backend confirms that the
        // email was actually sent or successfully queued.
        if (result.email_sent) {
          toast({
            tone: 'success',
            title: 'Quote sent',
            description: `Quote ${quote.quote_number} emailed successfully to ${
              result.recipient_email || email
            }.`,
          });
        } else if (result.email_queued) {
          toast({
            tone: 'success',
            title: 'Quote queued',
            description: `Quote ${quote.quote_number} has been queued for email delivery to ${
              result.recipient_email || email
            }.`,
          });
        } else {
          throw new Error(
            result.message ||
              'The quote was not emailed or queued successfully. You can share it via WhatsApp instead.',
          );
        }
      } else {
        // WhatsApp delivery requires a valid share URL.
        if (!result.whatsapp_share_url) {
          whatsappTab?.close();

          throw new Error(
            result.message ||
              'The quote was prepared, but a WhatsApp sharing link could not be created.',
          );
        }

        if (whatsappTab) {
          whatsappTab.location.href = result.whatsapp_share_url;
        } else {
          // Popup was blocked. Fall back to current-tab navigation.
          window.location.href = result.whatsapp_share_url;
        }

        toast({
          tone: 'success',
          title: 'Quote ready to share',
          description: `Quote ${quote.quote_number} is ready to share via WhatsApp. Review the message and send it to the client.`,
        });
      }

      // Close directly; closeDeliveryDialog() intentionally refuses to
      // close while deliveryBusy is true.
      setDeliveryQuote(null);
      setDeliveryEmail('');

      await table.reload();
    } catch (error: unknown) {
      whatsappTab?.close();

      setNotice({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Failed to deliver this quote.',
      });
    } finally {
      setDeliveryBusy(false);
      setSendingId(null);
    }
  };

  const handleConvert = async (quote: QuoteCardData) => {
    try {
      setConvertingId(quote.id);
      setNotice(null);

      const response = await fetch(
        `${API_BASE}/quotes/${quote.id}/convert`,
        {
          method: 'POST',
          credentials: 'include',
        },
      );

      if (!response.ok) {
        throw await responseError(
          response,
          'Could not convert this quote to an invoice.',
        );
      }

      const invoice =
        (await response.json()) as QuoteConversionResult;

      toast({
        tone: 'success',
        title: 'Quote converted',
        description: `Quote ${quote.quote_number} is now invoice ${invoice.invoice_number}.`,
      });

      await table.reload();

      // Navigate directly to the generated invoice when its ID is available.
      router.push(
        invoice.id ? `/invoices/${invoice.id}` : '/invoices',
      );
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Network error while converting the quote.',
      });
    } finally {
      setConvertingId(null);
    }
  };

  const columns: ColumnDef<QuoteCardData>[] = [
    {
      key: 'sequence_number',
      header: 'Quote',
      align: 'left',
      sortable: true,
      render: (quote) => (
        <div className="flex items-center gap-2">
          <Link
            href={`/quotes/${quote.id}`}
            className="font-bold underline-offset-4 hover:underline"
          >
            {quote.quote_number}
          </Link>

          {(quote.comment_count ?? 0) > 0 && (
            <span
              title={`${quote.comment_count} comment${
                (quote.comment_count ?? 0) > 1 ? 's' : ''
              }`}
              className="inline-flex items-center gap-1 rounded-small border-brut-thin border-ink bg-surface-tint px-1.5 py-0.5 text-caption font-bold text-ink"
            >
              <ChatDots className="h-3 w-3 text-text-muted" />
              <span>{quote.comment_count}</span>
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'client_name',
      header: 'Customer',
      align: 'left',
      render: (quote) => quote.client_name || 'Unnamed client',
    },
    {
      key: 'issue_date',
      header: 'Created',
      align: 'right',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (quote) => formatDate(quote.issue_date),
    },
    {
      key: 'expires_at',
      header: 'Expires',
      align: 'right',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (quote) => {
        const expired =
          (quote.is_expired || quote.effective_status === 'expired') &&
          !['accepted', 'converted'].includes(quote.status);

        return (
          <span className={expired ? 'font-bold text-danger' : ''}>
            {formatDate(quote.expires_at)}
          </span>
        );
      },
    },
    {
      key: 'total_minor',
      header: 'Net payable',
      align: 'right',
      render: (quote) => (
        <Money
          amountMinor={quote.net_payable_minor}
          currency={quote.currency}
          hideCurrencyCode
        />
      ),
    },
    {
      key: 'status',
      header: 'Status',
      align: 'left',
      sortable: true,
      cellClassName: 'whitespace-nowrap',
      render: (quote) => {
        const expired =
          (quote.is_expired || quote.effective_status === 'expired') &&
          !['accepted', 'converted'].includes(quote.status);

        return (
          <StatusPill
            status={
              expired ? 'expired' : quote.effective_status || quote.status
            }
          />
        );
      },
    },
  ];

  const emptyState = (
    <Card tone="peach" className="space-y-4 p-8 text-center">
      <BagCharacter
        size={48}
        mood="happy"
        className="mx-auto"
        decorative
      />

      <h2 className="text-title">no quotes here</h2>

      <p className="mx-auto max-w-sm text-body text-text-soft">
        {table.search.trim() || table.filters['status']
          ? 'No quotes match your current search and filters.'
          : 'Create your first quotes with an expiry date and an optional upfront deposit.'}
      </p>

      <Link href="/quotes/new" className={buttonStyles({ size: 'lg' })}>
        <Plus aria-hidden className="h-4 w-4" />
        Create a quote
      </Link>
    </Card>
  );

  const renderMobileCard = (quote: QuoteCardData) => (
    <QuoteRow
      quote={quote}
      sending={sendingId === quote.id}
      converting={convertingId === quote.id}
      onSend={openDeliveryDialog}
      onConvert={(item) => void handleConvert(item)}
    />
  );

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Documents"
        title="Quotes"
        description="Pitch with a clear expiry date, then turn an accepted quote into an invoice in one tap."
        actions={
          <Link
            href="/quotes/new"
            className={cn(
              buttonStyles({ variant: 'accent' }),
              'hidden sm:inline-flex',
            )}
          >
            <Plus aria-hidden className="h-4 w-4" />
            New quote
          </Link>
        }
      />

      <DocTabs className="mt-5" />

      {notice && (
        <Alert variant={notice.kind}>
          {notice.text}
        </Alert>
      )}

      <TableToolbar
        chips={QUOTE_STATUS_CHIPS}
        chipValue={table.filters['status'] || ''}
        onChipChange={(value) => table.setFilter('status', value)}
        chipLabel="Filter quotes by status"
        search={table.search}
        onSearchChange={table.setSearch}
        searchPlaceholder="Search quote number or customer"
        className="mt-5"
      />

      {table.error && (
        <ErrorState
          title="We couldn’t load your quotes"
          description="Check your connection and try again."
          retryLabel="Try again"
          onRetry={() => void table.reload()}
        />
      )}

      <DataTable
        columns={columns}
        rows={table.data?.items ?? []}
        getRowKey={(quote) => quote.id}
        loading={table.loading}
        emptyState={emptyState}
        sortBy={table.sortBy}
        sortOrder={table.sortOrder}
        onSort={table.toggleSort}
        renderMobileCard={renderMobileCard}
        tableClassName="min-w-[850px]"
        caption="Quotes table"
        getRowHref={(quote) => `/quotes/${quote.id}`}
        rowLabel={(quote) => `Open ${quote.quote_number}`}
      />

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

      <Dialog
        open={deliveryQuote !== null}
        onClose={closeDeliveryDialog}
        title={
          deliveryQuote
            ? `Send quote ${deliveryQuote.quote_number}`
            : 'Send quote'
        }
        className="max-h-[90dvh] overflow-y-auto"
      >
        {deliveryQuote && (
          <div className="space-y-4">
            <p className="text-body text-text-soft">
              Choose how to share this issued quote with{' '}
              <strong>
                {deliveryQuote.client_name || 'your client'}
              </strong>
              . Issuing the quote does not send it automatically.
            </p>

            <Field
              label="Client email"
              hint={
                deliveryEmail.trim()
                  ? 'This address will be saved to the client record before email is sent.'
                  : 'No email address is recorded. Enter one here or use WhatsApp.'
              }
            >
              {(fieldProps) => (
                <Input
                  type="email"
                  autoComplete="email"
                  placeholder="client@example.com"
                  value={deliveryEmail}
                  onChange={(event) =>
                    setDeliveryEmail(event.target.value)
                  }
                  {...fieldProps}
                />
              )}
            </Field>

            <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
              <Button
                variant="outline"
                zone="calm"
                disabled={deliveryBusy}
                onClick={closeDeliveryDialog}
              >
                Cancel
              </Button>

              <Button
                zone="calm"
                loading={deliveryBusy}
                disabled={!deliveryEmail.trim() || deliveryBusy}
                onClick={() => void handleDeliverQuote('email')}
              >
                Send by email
              </Button>

              <Button
                zone="calm"
                variant="outline"
                loading={deliveryBusy}
                disabled={deliveryBusy}
                onClick={() => void handleDeliverQuote('whatsapp')}
              >
                Share via WhatsApp
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </PageContainer>
  );
}
