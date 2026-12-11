'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Loader2,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserX,
} from 'lucide-react';

import {
  Alert,
  Button,
  Card,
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

type CustomerDetail = {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  workspaces: Array<{
    id: string;
    name: string;
    business_name: string;
    tier: string;
    country: string;
    default_currency: string;
  }>;
  active_sessions: Array<{
    id: string;
    workspace_id: string | null;
    created_at: string;
    expires_at: string;
  }>;
};

export function ControlPlaneCustomerDetail({
  userId,
}: {
  userId: string;
}) {
  const [customer, setCustomer] = useState<CustomerDetail | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const stepUp = useControlPlaneStepUp();

  const loadCustomer = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const result = await controlPlaneGetJson<CustomerDetail>(
        `/customers/${userId}`,
      );
      setCustomer(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load this customer.',
      );
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadCustomer();
  }, [loadCustomer]);

  async function runIntervention(
    action: 'suspend' | 'reinstate' | 'sessions/revoke',
    confirmText?: string,
  ) {
    if (busyAction) return;

    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      setError('Enter a reason of at least 5 characters first.');
      return;
    }

    if (confirmText && !window.confirm(confirmText)) {
      return;
    }

    setBusyAction(action);
    setError('');
    setNotice('');

    try {
      const purpose =
        action === 'suspend'
          ? 'customers.suspend'
          : action === 'reinstate'
            ? 'customers.reinstate'
            : 'security.sessions.revoke';

      const proof = await stepUp.request({
        purpose,
        actionLabel:
          action === 'sessions/revoke'
            ? 'revoke every active session for this customer'
            : action === 'suspend'
              ? 'suspend this customer and revoke their sessions'
              : 'reinstate this customer',
      });

      if (!proof) return;

      const res = await controlPlanePostJson<{ message: string }>(
        `/customers/${userId}/${action}`,
        { reason: trimmed },
        { 'X-Admin-Step-Up-Proof': proof },
      );
      setNotice(res.message);
      setReason('');
      await loadCustomer();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not complete that intervention.',
      );
    } finally {
      setBusyAction('');
    }
  }

  return (
    <PageContainer width="list">
      <div className="mb-4">
        <Link
          href="/control/customers"
          className="inline-flex items-center gap-1 text-body font-bold underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to customers
        </Link>
      </div>

      <PageHeader
        eyebrow="Customer 360"
        title={customer?.full_name || customer?.email || userId}
        description={`Customer ID: ${userId}`}
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadCustomer()}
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
            Loading customer details…
          </p>
        </Card>
      ) : customer ? (
        <div className="space-y-6">
          <Card zone="calm" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-title-s font-extrabold">
                Account &amp; interventions
              </h2>
              <span
                className={`border-brut-thin border-ink px-2 py-0.5 text-caption font-bold uppercase ${
                  customer.is_active
                    ? 'bg-leaf/20 text-text'
                    : 'bg-peach text-text'
                }`}
              >
                {customer.is_active ? 'Active' : 'Suspended'}
              </span>
            </div>

            <p className="text-body">
              <span className="font-bold">Email:</span> {customer.email}
              {customer.phone ? ` · Phone: ${customer.phone}` : ''}
            </p>
            <p className="text-caption text-text-muted">
              Created{' '}
              {new Date(customer.created_at).toLocaleString('en-GB')}
            </p>

            <TextField
              id="customer-intervention-reason"
              label="Intervention reason"
              required
              maxLength={500}
              hint="Recorded in the platform audit log (minimum 5 characters)."
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />

            <div className="flex flex-wrap gap-2">
              {customer.is_active ? (
                <Button
                  type="button"
                  variant="danger"
                  loading={busyAction === 'suspend'}
                  disabled={busyAction !== ''}
                  onClick={() =>
                    void runIntervention(
                      'suspend',
                      `Suspend ${customer.email}? All active sessions will be revoked immediately.`,
                    )
                  }
                >
                  <UserX className="h-4 w-4" aria-hidden="true" />
                  Suspend customer
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  loading={busyAction === 'reinstate'}
                  disabled={busyAction !== ''}
                  onClick={() => void runIntervention('reinstate')}
                >
                  <UserCheck className="h-4 w-4" aria-hidden="true" />
                  Reinstate customer
                </Button>
              )}

              <Button
                type="button"
                variant="outline"
                loading={busyAction === 'sessions/revoke'}
                disabled={busyAction !== ''}
                onClick={() =>
                  void runIntervention(
                    'sessions/revoke',
                    `Revoke all active sessions for ${customer.email}?`,
                  )
                }
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                Revoke active sessions ({customer.active_sessions.length})
              </Button>
            </div>
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Workspaces ({customer.workspaces.length})
            </h2>
            {customer.workspaces.length === 0 ? (
              <p className="text-body text-text-muted">
                This customer owns no workspaces.
              </p>
            ) : (
              <ul className="space-y-2">
                {customer.workspaces.map((ws) => (
                  <li
                    key={ws.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div>
                      <p className="font-extrabold">{ws.business_name}</p>
                      <p className="text-caption text-text-muted">
                        {ws.id} · {ws.tier} · {ws.country} /{' '}
                        {ws.default_currency}
                      </p>
                    </div>
                    <Link
                      href={`/control/workspaces/${ws.id}`}
                      className="inline-flex min-h-11 items-center rounded-btn border-brut border-ink bg-surface px-4 text-sm font-bold text-text shadow-brut hover:bg-surface-tint"
                    >
                      Inspect workspace
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
      {stepUp.dialog}
    </PageContainer>
  );
}
