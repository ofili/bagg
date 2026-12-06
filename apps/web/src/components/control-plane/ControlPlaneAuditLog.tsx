'use client';

import { useCallback, useEffect, useState } from 'react';
import { FileSearch, Loader2, RefreshCw } from 'lucide-react';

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

type AuditEvent = {
  id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  outcome: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  correlation_id: string | null;
  occurred_at: string;
};

const OUTCOME_OPTIONS = [
  { value: '', label: 'All outcomes' },
  { value: 'success', label: 'Success' },
  { value: 'failure', label: 'Failure' },
  { value: 'denied', label: 'Denied' },
  { value: 'partial', label: 'Partial' },
];

export function ControlPlaneAuditLog() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (outcomeFilter) params.set('outcome', outcomeFilter);
      if (actionFilter.trim()) {
        params.set('action', actionFilter.trim());
      }
      const query = params.toString() ? `?${params.toString()}` : '';
      const result = await controlPlaneGetJson<AuditEvent[]>(
        `/audit${query}`,
      );
      setEvents(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load platform audit events.',
      );
    } finally {
      setLoading(false);
    }
  }, [actionFilter, outcomeFilter]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Platform governance"
        title="Audit log"
        description="Append-only record of Control Plane authentication, RBAC, and operational actions."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadAudit()}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}

      <Card zone="calm" className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="audit-action-filter"
            label="Filter by exact action"
            optional
            placeholder="e.g. admin.staff.invited"
            value={actionFilter}
            onChange={(event) => setActionFilter(event.target.value)}
          />

          <BaggSelect
            label="Outcome"
            value={outcomeFilter}
            options={OUTCOME_OPTIONS}
            onChange={setOutcomeFilter}
            disabled={loading}
          />
        </div>

        {loading ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading audit events…
          </p>
        ) : events.length === 0 ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <FileSearch className="h-4 w-4" aria-hidden="true" />
            No platform audit events match this filter.
          </p>
        ) : (
          <ul className="space-y-2">
            {events.map((event) => (
              <li
                key={event.id}
                className="border-brut-thin border-ink bg-surface p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-extrabold">{event.action}</p>
                  <span className="border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption font-bold uppercase">
                    {event.outcome}
                  </span>
                </div>
                <p className="text-caption text-text-soft">
                  Target: {event.target_type} ({event.target_id}) ·
                  Actor: {event.actor_type}
                  {event.actor_id ? ` (${event.actor_id})` : ''}
                </p>
                {event.reason && (
                  <p className="text-body text-text">
                    Reason: {event.reason}
                  </p>
                )}
                <p className="text-caption text-text-muted">
                  {new Date(event.occurred_at).toLocaleString('en-GB')}
                  {event.correlation_id
                    ? ` · Request ${event.correlation_id}`
                    : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
