'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, RefreshCw, ShieldPlus } from 'lucide-react';

import {
  Alert,
  BaggSelect,
  Button,
  Card,
  EmailField,
  PageContainer,
  PageHeader,
  TextField,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
  controlPlanePostJson,
} from '@/lib/control-plane-api';
import { useControlPlaneStepUp } from './ControlPlaneStepUp';

type WorkspaceDetail = {
  id: string;
  name: string;
  business_name: string;
  country: string;
  timezone: string;
  default_currency: string;
  tier: string;
  onboarding_completed: boolean;
  created_at: string;
  owner: {
    id: string;
    email: string;
    full_name: string | null;
    is_active: boolean;
  };
  subscription: {
    plan: string;
    subscription_status: string;
    access_source: string;
    is_paid: boolean;
    in_grace_period: boolean;
    current_period_end: string | null;
  };
  entitlements: Record<string, boolean | number | null>;
  available_entitlement_keys: string[];
  usage?: {
    period_start: string;
    metrics: {
      'documents.send.monthly_limit'?: {
        used: number;
        invoices_sent: number;
        quotes_sent: number;
        limit: number | null;
        remaining: number | null;
      };
    };
  };
};

type WorkspaceBilling = {
  credit_balance: number;
  credit_ledger: Array<{
    id: string;
    amount: number;
    balance_after: number;
    reason: string;
    description: string | null;
    created_at: string;
  }>;
  checkouts: Array<{
    id: string;
    provider: string;
    provider_reference: string;
    purchase_type: string;
    currency: string;
    amount_minor: number;
    status: string;
    failure_reason: string | null;
    created_at: string;
  }>;
};

type EntitlementOverride = {
  id: string;
  workspace_id: string;
  entitlement_key: string;
  override_value: boolean | number | null;
  reason: string;
  status: string;
  created_by_admin_id: string;
  effective_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by_admin_id: string | null;
  revocation_reason: string | null;
};

type ControlPlaneMe = {
  access?: {
    permissions?: string[];
    workspaces?: Array<{
      workspace_id: string;
      roles: string[];
      permissions: string[];
    }>;
  };
};

function defaultExpiryInput(): string {
  const date = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 16);
}

function parseOverrideValue(
  key: string,
  raw: string,
): boolean | number | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null' || trimmed === 'unlimited' || trimmed === '') {
    return key.endsWith('_limit') ? null : true;
  }
  const numeric = Number(trimmed);
  if (Number.isInteger(numeric) && numeric >= 0) {
    return numeric;
  }
  throw new Error(
    'Enter true, false, a non-negative whole number, or null for unlimited.',
  );
}

function formatValue(value: boolean | number | null): string {
  if (value === null) return 'Unlimited (null)';
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  return String(value);
}

function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  return `credit-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export function ControlPlaneWorkspaceDetail({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const [workspace, setWorkspace] = useState<WorkspaceDetail | null>(
    null,
  );
  const [billing, setBilling] = useState<WorkspaceBilling | null>(null);
  const [overrides, setOverrides] = useState<EntitlementOverride[]>(
    [],
  );
  const [creditDelta, setCreditDelta] = useState('5');
  const [creditReason, setCreditReason] = useState('');
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditError, setCreditError] = useState('');
  const [creditIdempotencyKey, setCreditIdempotencyKey] = useState<
    string | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [workspaceAccess, setWorkspaceAccess] = useState<
    Array<{
      workspace_id: string;
      roles: string[];
      permissions: string[];
    }>
  >([]);

  const [transferEmail, setTransferEmail] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState('');

  const [onboardingReason, setOnboardingReason] = useState('');
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingError, setOnboardingError] = useState('');

  const [overrideKey, setOverrideKey] = useState(
    'invoices.recurring.enabled',
  );
  const [overrideValue, setOverrideValue] = useState('true');
  const [overrideExpiry, setOverrideExpiry] = useState(
    defaultExpiryInput,
  );
  const [overrideReason, setOverrideReason] = useState('');
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState('');
  const [revokingId, setRevokingId] = useState('');
  const [revokeReason, setRevokeReason] = useState('');
  const stepUp = useControlPlaneStepUp();

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const [detail, overrideList, billingDetail] = await Promise.all([
        controlPlaneGetJson<WorkspaceDetail>(
          `/workspaces/${workspaceId}`,
        ),
        controlPlaneGetJson<EntitlementOverride[]>(
          `/workspaces/${workspaceId}/entitlement-overrides`,
        ).catch(() => [] as EntitlementOverride[]),
        controlPlaneGetJson<WorkspaceBilling>(
          `/workspaces/${workspaceId}/billing`,
        ).catch(() => null),
      ]);

      setWorkspace(detail);
      setOverrides(overrideList);
      setBilling(billingDetail);
      if (
        detail.available_entitlement_keys.length > 0 &&
        !detail.available_entitlement_keys.includes(overrideKey)
      ) {
        setOverrideKey(detail.available_entitlement_keys[0]);
      }
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load this workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [overrideKey, workspaceId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    let cancelled = false;
  
    async function loadPermissions() {
      try {
        const identity =
          await controlPlaneGetJson<ControlPlaneMe>('/me');
  
        if (!cancelled) {
          setPermissions(identity.access?.permissions ?? []);
          setWorkspaceAccess(identity.access?.workspaces ?? []);
        }
      } catch {
        // The API still enforces permission on every action.
      }
    }
  
    void loadPermissions();
  
    return () => {
      cancelled = true;
    };
  }, []);

  const canManageWorkspace =
    (permissions?.includes('workspaces.manage') ?? false) ||
    workspaceAccess.some(
      (access) =>
        access.workspace_id === workspaceId &&
        access.permissions.includes('workspaces.manage'),
    );

  async function submitGrant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (grantBusy) return;

    setGrantError('');
    setNotice('');

    let parsedValue: boolean | number | null;
    try {
      parsedValue = parseOverrideValue(overrideKey, overrideValue);
    } catch (err) {
      setGrantError(
        err instanceof Error ? err.message : 'Invalid override value.',
      );
      return;
    }

    const expiryDate = new Date(overrideExpiry);
    if (Number.isNaN(expiryDate.getTime())) {
      setGrantError('Provide a valid expiry date and time.');
      return;
    }

    setGrantBusy(true);
    try {
      const proof = await stepUp.request({
        purpose: 'entitlements.grant',
        actionLabel: `grant the ${overrideKey} entitlement override`,
      });

      if (!proof) return;

      await controlPlanePostJson(
        `/workspaces/${workspaceId}/entitlement-overrides`,
        {
          entitlement_key: overrideKey,
          override_value: parsedValue,
          expires_at: expiryDate.toISOString(),
          reason: overrideReason.trim(),
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );
      setNotice(`Granted override for ${overrideKey}.`);
      setOverrideReason('');
      await loadWorkspace();
    } catch (err) {
      setGrantError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not grant that entitlement override.',
      );
    } finally {
      setGrantBusy(false);
    }
  }

  async function submitCreditAdjustment(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (creditBusy) return;

    setCreditError('');
    setNotice('');

    const delta = Number(creditDelta.trim());
    if (!Number.isInteger(delta) || delta === 0) {
      setCreditError('Enter a non-zero whole number of credits.');
      return;
    }

    setCreditBusy(true);
    const idempotencyKey =
      creditIdempotencyKey ?? newIdempotencyKey();
    setCreditIdempotencyKey(idempotencyKey);

    try {
      const proof = await stepUp.request({
        purpose: 'billing.credits.adjust',
        actionLabel: `adjust workspace credits by ${delta > 0 ? `+${delta}` : delta}`,
      });

      if (!proof) return;

      const res = await controlPlanePostJson<{
        delta: number;
        balance_after: number;
      }>(
        `/workspaces/${workspaceId}/credits/adjust`,
        {
          delta,
          reason: creditReason.trim(),
        },
        {
          'Idempotency-Key': idempotencyKey,
          'X-Admin-Step-Up-Proof': proof,
        },
      );
      setCreditIdempotencyKey(null);
      setNotice(
        `Adjusted credits by ${res.delta > 0 ? `+${res.delta}` : res.delta}. New balance: ${res.balance_after}.`,
      );
      setCreditReason('');
      await loadWorkspace();
    } catch (err) {
      setCreditError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not adjust credits.',
      );
    } finally {
      setCreditBusy(false);
    }
  }

  async function submitOwnershipTransfer(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (transferBusy) return;

    setTransferError('');
    setNotice('');

    if (transferReason.trim().length < 5) {
      setTransferError(
        'Enter a reason of at least 5 characters for the audit trail.',
      );
      return;
    }

    if (
      !window.confirm(
        `Transfer ownership of ${workspace?.business_name || workspaceId} to ${transferEmail.trim()}? The current owner loses ownership immediately.`,
      )
    ) {
      return;
    }

    setTransferBusy(true);
    try {
      const proof = await stepUp.request({
        purpose: 'workspaces.ownership.transfer',
        actionLabel: `transfer ownership of ${workspace?.business_name || workspaceId} to ${transferEmail.trim()}`,
        description:
          'The current owner loses ownership immediately and the target becomes the workspace owner.',
      });

      if (!proof) return;

      const result = await controlPlanePostJson<{
        new_owner_id: string;
      }>(
        `/workspaces/${workspaceId}/transfer-ownership`,
        {
          target_email: transferEmail.trim(),
          reason: transferReason.trim(),
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );

      setNotice(
        `Ownership transferred to ${transferEmail.trim()} (${result.new_owner_id}).`,
      );
      setTransferEmail('');
      setTransferReason('');
      await loadWorkspace();
    } catch (err) {
      setTransferError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not transfer workspace ownership.',
      );
    } finally {
      setTransferBusy(false);
    }
  }

  async function resetOnboarding() {
    if (onboardingBusy) return;

    setOnboardingError('');
    setNotice('');

    if (onboardingReason.trim().length < 5) {
      setOnboardingError(
        'Enter a reason of at least 5 characters for the audit trail.',
      );
      return;
    }

    if (
      !window.confirm(
        `Reset onboarding for ${workspace?.business_name || workspaceId}? Completed steps are cleared and the owner must complete onboarding again.`,
      )
    ) {
      return;
    }

    setOnboardingBusy(true);
    try {
      const result = await controlPlanePostJson<{
        progress_reset: boolean;
      }>(`/workspaces/${workspaceId}/onboarding/reset`, {
        reason: onboardingReason.trim(),
      });

      setNotice(
        result.progress_reset
          ? 'Workspace onboarding reset. Progress was cleared.'
          : 'Workspace onboarding reset. No onboarding progress record existed.',
      );
      setOnboardingReason('');
      await loadWorkspace();
    } catch (err) {
      setOnboardingError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not reset workspace onboarding.',
      );
    } finally {
      setOnboardingBusy(false);
    }
  }

  async function handleRevoke(override: EntitlementOverride) {
    if (revokingId) return;

    const effectiveReason = revokeReason.trim();
    if (!effectiveReason) {
      setError(
        'Enter a revocation reason before revoking an override.',
      );
      return;
    }

    setRevokingId(override.id);
    setError('');
    setNotice('');

    try {
      const proof = await stepUp.request({
        purpose: 'entitlements.revoke',
        actionLabel: `revoke the ${override.entitlement_key} entitlement override`,
      });

      if (!proof) return;

      await controlPlanePostJson(
        `/workspaces/${workspaceId}/entitlement-overrides/${override.id}/revoke`,
        { reason: effectiveReason },
        { 'X-Admin-Step-Up-Proof': proof },
      );
      setNotice(`Revoked override for ${override.entitlement_key}.`);
      setRevokeReason('');
      await loadWorkspace();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not revoke that override.',
      );
    } finally {
      setRevokingId('');
    }
  }

  return (
    <PageContainer width="list">
      <div className="mb-4">
        <Link
          href="/control/workspaces"
          className="inline-flex items-center gap-1 text-body font-bold underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to workspaces
        </Link>
      </div>

      <PageHeader
        eyebrow="Workspace 360"
        title={workspace?.business_name || workspaceId}
        description={`Workspace ID: ${workspaceId}`}
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadWorkspace()}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {loading ? (
        <Card zone="calm">
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading workspace details…
          </p>
        </Card>
      ) : workspace ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card zone="calm" className="space-y-2">
              <h2 className="text-title-s font-extrabold">
                Tenant &amp; owner
              </h2>
              <p className="text-body">
                <span className="font-bold">Owner:</span>{' '}
                <Link
                  href={`/control/customers/${workspace.owner.id}`}
                  className="underline"
                >
                  {workspace.owner.email}
                </Link>
                {workspace.owner.full_name
                  ? ` (${workspace.owner.full_name})`
                  : ''}
              </p>
              <p className="text-body">
                <span className="font-bold">Locale:</span>{' '}
                {workspace.country} · {workspace.default_currency} ·{' '}
                {workspace.timezone}
              </p>
              <p className="text-caption text-text-muted">
                Owner status:{' '}
                {workspace.owner.is_active ? 'Active' : 'Inactive'} ·
                Onboarding:{' '}
                {workspace.onboarding_completed
                  ? 'Complete'
                  : 'Incomplete'}
              </p>
            </Card>

            <Card zone="calm" className="space-y-2">
              <h2 className="text-title-s font-extrabold">
                Subscription &amp; access
              </h2>
              <p className="text-body">
                <span className="font-bold">Plan:</span>{' '}
                {workspace.subscription.plan} (
                {workspace.subscription.subscription_status})
              </p>
              <p className="text-body">
                <span className="font-bold">Access source:</span>{' '}
                {workspace.subscription.access_source}
              </p>
              <p className="text-caption text-text-muted">
                Paid: {workspace.subscription.is_paid ? 'Yes' : 'No'} ·
                Grace period:{' '}
                {workspace.subscription.in_grace_period ? 'Yes' : 'No'}
              </p>
            </Card>
          </div>

          {canManageWorkspace && (
            <Card zone="calm" className="space-y-5">
              <div>
                <h2 className="text-title-s font-extrabold">
                  Workspace actions
                </h2>
                <p className="text-body text-text-soft">
                  High-impact changes are recorded in the platform
                  audit log with the reason you provide.
                </p>
              </div>

              <div className="space-y-4">
                <h3 className="text-body font-extrabold">
                  Transfer ownership
                </h3>

                {transferError && (
                  <Alert variant="error">{transferError}</Alert>
                )}

                <form
                  onSubmit={submitOwnershipTransfer}
                  className="space-y-3"
                >
                  <div className="grid gap-4 sm:grid-cols-2">
                    <EmailField
                      id="workspace-transfer-email"
                      label="New owner email"
                      required
                      autoComplete="email"
                      autoCapitalize="none"
                      hint="The customer must already be active."
                      value={transferEmail}
                      onChange={(event) =>
                        setTransferEmail(event.target.value)
                      }
                      disabled={transferBusy}
                    />

                    <TextField
                      id="workspace-transfer-reason"
                      label="Reason"
                      required
                      minLength={5}
                      maxLength={500}
                      value={transferReason}
                      onChange={(event) =>
                        setTransferReason(event.target.value)
                      }
                      disabled={transferBusy}
                    />
                  </div>

                  <Button
                    type="submit"
                    variant="outline"
                    loading={transferBusy}
                  >
                    Transfer ownership
                  </Button>
                </form>
              </div>

              <div className="space-y-4 border-t-2 border-ink pt-4">
                <h3 className="text-body font-extrabold">
                  Reset onboarding
                </h3>

                {onboardingError && (
                  <Alert variant="error">{onboardingError}</Alert>
                )}

                <TextField
                  id="workspace-onboarding-reason"
                  label="Reason"
                  required
                  minLength={5}
                  maxLength={500}
                  hint="Clears completed steps and requires onboarding to run again."
                  value={onboardingReason}
                  onChange={(event) =>
                    setOnboardingReason(event.target.value)
                  }
                  disabled={onboardingBusy}
                />

                <Button
                  type="button"
                  variant="danger"
                  loading={onboardingBusy}
                  onClick={() => void resetOnboarding()}
                >
                  Reset onboarding
                </Button>
              </div>
            </Card>
          )}

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Effective entitlements
            </h2>
            {workspace.usage?.metrics?.['documents.send.monthly_limit'] && (
              <p className="text-body text-text-soft">
                Monthly document sends:{' '}
                <span className="font-extrabold text-text">
                  {
                    workspace.usage.metrics['documents.send.monthly_limit']
                      .used
                  }
                </span>{' '}
                /{' '}
                {workspace.usage.metrics['documents.send.monthly_limit']
                  .limit ?? 'Unlimited'}{' '}
                (
                {
                  workspace.usage.metrics['documents.send.monthly_limit']
                    .invoices_sent
                }{' '}
                invoices,{' '}
                {
                  workspace.usage.metrics['documents.send.monthly_limit']
                    .quotes_sent
                }{' '}
                quotes)
              </p>
            )}
            <ul className="grid gap-2 sm:grid-cols-2">
              {Object.entries(workspace.entitlements).map(
                ([key, value]) => (
                  <li
                    key={key}
                    className="flex items-center justify-between border-brut-thin border-ink bg-surface p-3 text-body"
                  >
                    <code className="text-caption font-bold">{key}</code>
                    <span className="font-extrabold">
                      {formatValue(value)}
                    </span>
                  </li>
                ),
              )}
            </ul>
          </Card>

          <Card zone="calm" className="space-y-4">
            <div className="flex items-start gap-2">
              <ShieldPlus
                className="mt-0.5 h-5 w-5"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-title-s font-extrabold">
                  Grant entitlement override
                </h2>
                <p className="text-body text-text-soft">
                  Temporary override recorded in the platform audit
                  trail.
                </p>
              </div>
            </div>

            {grantError && <Alert variant="error">{grantError}</Alert>}

            <form onSubmit={submitGrant} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <BaggSelect
                  label="Entitlement key"
                  value={overrideKey}
                  options={workspace.available_entitlement_keys.map(
                    (key) => ({ value: key, label: key }),
                  )}
                  onChange={setOverrideKey}
                  disabled={grantBusy}
                  required
                />

                <TextField
                  id="override-value"
                  label="Override value"
                  required
                  hint="true, false, whole number, or null for unlimited"
                  value={overrideValue}
                  onChange={(event) =>
                    setOverrideValue(event.target.value)
                  }
                  disabled={grantBusy}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  id="override-expiry"
                  label="Expires at (UTC)"
                  type="datetime-local"
                  required
                  value={overrideExpiry}
                  onChange={(event) =>
                    setOverrideExpiry(event.target.value)
                  }
                  disabled={grantBusy}
                />

                <TextField
                  id="override-reason"
                  label="Reason"
                  required
                  maxLength={1000}
                  value={overrideReason}
                  onChange={(event) =>
                    setOverrideReason(event.target.value)
                  }
                  disabled={grantBusy}
                />
              </div>

              <Button type="submit" loading={grantBusy}>
                Grant override
              </Button>
            </form>
          </Card>

          <Card zone="calm" className="space-y-4">
            <h2 className="text-title-s font-extrabold">
              Entitlement overrides ({overrides.length})
            </h2>

            <TextField
              id="revoke-override-reason"
              label="Revocation reason"
              optional
              maxLength={1000}
              hint="Required when revoking an active override below."
              value={revokeReason}
              onChange={(event) => setRevokeReason(event.target.value)}
            />

            {overrides.length === 0 ? (
              <p className="text-body text-text-muted">
                No entitlement overrides recorded for this workspace.
              </p>
            ) : (
              <ul className="space-y-3">
                {overrides.map((override) => (
                  <li
                    key={override.id}
                    className="flex flex-wrap items-start justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div className="space-y-1">
                      <p className="font-extrabold">
                        <code>{override.entitlement_key}</code> →{' '}
                        {formatValue(override.override_value)}{' '}
                        <span className="ml-2 border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption uppercase">
                          {override.status}
                        </span>
                      </p>
                      <p className="text-body text-text-soft">
                        Reason: {override.reason}
                      </p>
                      <p className="text-caption text-text-muted">
                        Expires{' '}
                        {new Date(
                          override.expires_at,
                        ).toLocaleString('en-GB')}
                        {override.revocation_reason
                          ? ` · Revoked: ${override.revocation_reason}`
                          : ''}
                      </p>
                    </div>

                    {override.status === 'active' && (
                      <Button
                        type="button"
                        variant="danger"
                        size="md"
                        loading={revokingId === override.id}
                        disabled={revokingId !== ''}
                        onClick={() => void handleRevoke(override)}
                      >
                        Revoke
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {billing && (
            <Card zone="calm" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-title-s font-extrabold">
                  Billing credits &amp; ledger
                </h2>
                <span className="border-brut-thin border-ink bg-surface-tint px-3 py-1 text-body font-extrabold">
                  Balance: {billing.credit_balance}
                </span>
              </div>

              {creditError && <Alert variant="error">{creditError}</Alert>}

              <form
                onSubmit={submitCreditAdjustment}
                className="grid gap-3 sm:grid-cols-[140px_1fr_auto] sm:items-end"
              >
                <TextField
                  id="credit-delta"
                  label="Credit delta"
                  type="number"
                  required
                  value={creditDelta}
                  onChange={(event) => {
                    setCreditDelta(event.target.value);
                    setCreditIdempotencyKey(null);
                  }}
                  disabled={creditBusy}
                />
                <TextField
                  id="credit-reason"
                  label="Adjustment reason"
                  required
                  minLength={5}
                  maxLength={500}
                  value={creditReason}
                  onChange={(event) => {
                    setCreditReason(event.target.value);
                    setCreditIdempotencyKey(null);
                  }}
                  disabled={creditBusy}
                />
                <Button type="submit" loading={creditBusy}>
                  Adjust credits
                </Button>
              </form>

              {billing.credit_ledger.length > 0 && (
                <ul className="space-y-2">
                  {billing.credit_ledger.slice(0, 8).map((entry) => (
                    <li
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-brut-thin border-ink bg-surface p-2 text-caption"
                    >
                      <span>
                        <strong>
                          {entry.amount > 0
                            ? `+${entry.amount}`
                            : entry.amount}
                        </strong>{' '}
                        ({entry.reason})
                        {entry.description ? ` — ${entry.description}` : ''}
                      </span>
                      <span className="text-text-muted">
                        Balance after: {entry.balance_after}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
      ) : null}
      {stepUp.dialog}
    </PageContainer>
  );
}
