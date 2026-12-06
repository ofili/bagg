'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CreditCard,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';

import {
  Alert,
  BaggSelect,
  Button,
  Card,
  PageContainer,
  PageHeader,
  TextField,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
} from '@/lib/control-plane-api';

type BillingOverview = {
  subscriptions: Array<{
    id: string;
    workspace_id: string;
    business_name: string;
    tier: string;
    status: string;
    plan_code: string | null;
    currency: string;
    amount_minor: number;
    billing_interval: string;
    processor: string;
    processor_subscription_code: string | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    dunning_attempts: number;
  }>;
  checkouts: Array<{
    id: string;
    workspace_id: string;
    business_name: string;
    provider: string;
    provider_reference: string;
    provider_transaction_id: string | null;
    purchase_type: string;
    plan_code: string | null;
    pack_code: string | null;
    currency: string;
    amount_minor: number;
    status: string;
    failure_reason: string | null;
    paid_at: string | null;
    created_at: string;
  }>;
  webhook_issues: Array<{
    id: string;
    processor: string;
    event_type: string;
    processed: boolean;
    error_message: string | null;
    created_at: string;
  }>;
};

const SUB_STATUS_OPTIONS = [
  { value: '', label: 'All subscriptions' },
  { value: 'active', label: 'Active' },
  { value: 'past_due', label: 'Past due' },
  { value: 'canceled', label: 'Canceled' },
  { value: 'downgraded', label: 'Downgraded' },
];

const CHECKOUT_STATUS_OPTIONS = [
  { value: '', label: 'All checkouts' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'pending', label: 'Pending' },
  { value: 'failed', label: 'Failed' },
  { value: 'initializing', label: 'Initializing' },
];

function formatMinor(amountMinor: number, currency: string) {
  return `${currency} ${(amountMinor / 100).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function ControlPlaneBilling() {
  const [data, setData] = useState<BillingOverview | null>(null);
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [subStatus, setSubStatus] = useState('');
  const [checkoutStatus, setCheckoutStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());
      if (subStatus) params.set('subscription_status', subStatus);
      if (checkoutStatus) params.set('checkout_status', checkoutStatus);
      const suffix = params.toString() ? `?${params.toString()}` : '';

      const result = await controlPlaneGetJson<BillingOverview>(
        `/billing/overview${suffix}`,
      );
      setData(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load billing diagnostics.',
      );
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, checkoutStatus, subStatus]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedQuery(queryInput);
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Commercial operations"
        title="Billing & checkouts"
        description="Investigate workspace subscriptions, checkout references, failed payments, and webhook reconciliation issues."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadOverview()}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}

      <Card zone="calm" className="space-y-4">
        <form
          onSubmit={submitSearch}
          className="grid gap-3 sm:grid-cols-[1fr_180px_180px_auto] sm:items-end"
        >
          <TextField
            id="billing-search"
            label="Search billing"
            optional
            placeholder="Workspace ID, business, or provider reference"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
          />
          <BaggSelect
            label="Subscription"
            value={subStatus}
            options={SUB_STATUS_OPTIONS}
            onChange={setSubStatus}
            disabled={loading}
          />
          <BaggSelect
            label="Checkout"
            value={checkoutStatus}
            options={CHECKOUT_STATUS_OPTIONS}
            onChange={setCheckoutStatus}
            disabled={loading}
          />
          <Button type="submit" disabled={loading}>
            <Search className="h-4 w-4" aria-hidden="true" />
            Filter
          </Button>
        </form>
      </Card>

      {loading ? (
        <Card zone="calm">
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading billing overview…
          </p>
        </Card>
      ) : data ? (
        <div className="space-y-6">
          <Card zone="calm" className="space-y-3">
            <div className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" aria-hidden="true" />
              <h2 className="text-title-s font-extrabold">
                Subscriptions ({data.subscriptions.length})
              </h2>
            </div>

            {data.subscriptions.length === 0 ? (
              <p className="text-body text-text-muted">
                No subscriptions match these filters.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.subscriptions.map((sub) => (
                  <li
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div>
                      <p className="font-extrabold">
                        {sub.business_name} ·{' '}
                        <span className="uppercase">{sub.tier}</span> (
                        {sub.status})
                      </p>
                      <p className="text-caption text-text-soft">
                        {formatMinor(sub.amount_minor, sub.currency)} /{' '}
                        {sub.billing_interval} · {sub.processor}
                        {sub.processor_subscription_code
                          ? ` (${sub.processor_subscription_code})`
                          : ''}
                        {sub.dunning_attempts > 0
                          ? ` · Dunning: ${sub.dunning_attempts}`
                          : ''}
                      </p>
                    </div>

                    <Link
                      href={`/control/workspaces/${sub.workspace_id}`}
                      className="inline-flex min-h-11 items-center rounded-btn border-brut border-ink bg-surface px-4 text-sm font-bold text-text shadow-brut hover:bg-surface-tint"
                    >
                      Inspect workspace
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Recent checkouts ({data.checkouts.length})
            </h2>
            {data.checkouts.length === 0 ? (
              <p className="text-body text-text-muted">
                No checkout intents match these filters.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.checkouts.map((co) => (
                  <li
                    key={co.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div className="space-y-0.5">
                      <p className="font-extrabold">
                        {co.business_name} · {co.purchase_type} (
                        {co.status})
                      </p>
                      <p className="text-caption text-text-soft">
                        {formatMinor(co.amount_minor, co.currency)} ·{' '}
                        {co.provider} · Ref: {co.provider_reference}
                        {co.failure_reason
                          ? ` · Failure: ${co.failure_reason}`
                          : ''}
                      </p>
                    </div>
                    <Link
                      href={`/control/workspaces/${co.workspace_id}`}
                      className="text-body font-bold underline"
                    >
                      Workspace
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card zone="calm" className="space-y-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              <h2 className="text-title-s font-extrabold">
                Webhook reconciliation issues (
                {data.webhook_issues.length})
              </h2>
            </div>
            {data.webhook_issues.length === 0 ? (
              <p className="text-body text-text-muted">
                No unprocessed or errored billing webhooks.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.webhook_issues.map((wh) => (
                  <li
                    key={wh.id}
                    className="border-brut-thin border-ink bg-surface p-3"
                  >
                    <p className="font-extrabold">
                      {wh.processor} · {wh.event_type}
                    </p>
                    <p className="text-caption text-text-soft">
                      Processed: {wh.processed ? 'Yes' : 'No'}
                      {wh.error_message ? ` · ${wh.error_message}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
    </PageContainer>
  );
}
