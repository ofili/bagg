
'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Download,
  FileSearch,
  Loader2,
  RefreshCw,
} from 'lucide-react';

import {
  Alert,
  BaggSelect,
  Button,
  Card,
  DateField,
  PageContainer,
  PageHeader,
  Pagination,
  TextField,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlaneDownload,
  controlPlaneGetJsonWithTotal,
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

type AuditFilters = {
  action: string;
  outcome: string;
  targetType: string;
  targetId: string;
  actorType: string;
  actorId: string;
  correlationId: string;
  fromDate: string;
  toDate: string;
};

const EMPTY_FILTERS: AuditFilters = {
  action: '',
  outcome: '',
  targetType: '',
  targetId: '',
  actorType: '',
  actorId: '',
  correlationId: '',
  fromDate: '',
  toDate: '',
};

const OUTCOME_OPTIONS = [
  { value: '', label: 'All outcomes' },
  { value: 'success', label: 'Success' },
  { value: 'failure', label: 'Failure' },
  { value: 'denied', label: 'Denied' },
  { value: 'partial', label: 'Partial' },
];

const ACTOR_TYPE_OPTIONS = [
  { value: '', label: 'All actors' },
  { value: 'admin', label: 'Staff admin' },
  { value: 'system', label: 'System' },
  { value: 'service', label: 'Service' },
];

function buildAuditParams(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();

  if (filters.action.trim()) {
    params.set('action', filters.action.trim());
  }
  if (filters.outcome) params.set('outcome', filters.outcome);
  if (filters.targetType.trim()) {
    params.set('target_type', filters.targetType.trim());
  }
  if (filters.targetId.trim()) {
    params.set('target_id', filters.targetId.trim());
  }
  if (filters.actorType) params.set('actor_type', filters.actorType);
  if (filters.actorId.trim()) {
    params.set('actor_id', filters.actorId.trim());
  }
  if (filters.correlationId.trim()) {
    params.set('correlation_id', filters.correlationId.trim());
  }
  if (filters.fromDate) params.set('from_date', filters.fromDate);
  if (filters.toDate) params.set('to_date', filters.toDate);

  return params;
}

function saveBlob(blob: Blob, filename: string) {
  if (
    typeof URL.createObjectURL !== 'function' ||
    typeof document === 'undefined'
  ) {
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();

  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export function ControlPlaneAuditLog() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(25);
  const [draftFilters, setDraftFilters] =
    useState<AuditFilters>(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] =
    useState<AuditFilters>(EMPTY_FILTERS);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadSequence = useRef(0);

  const loadAudit = useCallback(
    async (
      filters: AuditFilters,
      targetPage: number,
      targetPerPage: number,
      signal?: AbortSignal,
    ) => {
      const sequence = ++loadSequence.current;

      setLoading(true);
      setError('');

      try {
        const params = buildAuditParams(filters);
        params.set('limit', String(targetPerPage));
        params.set(
          'offset',
          String((targetPage - 1) * targetPerPage),
        );

        const result = await controlPlaneGetJsonWithTotal<AuditEvent[]>(
          `/audit?${params.toString()}`,
          signal,
        );

        if (signal?.aborted || sequence !== loadSequence.current) {
          return;
        }

        setEvents(result.data);
        setTotal(result.total ?? result.data.length);
      } catch (err) {
        if (signal?.aborted || sequence !== loadSequence.current) {
          return;
        }

        setError(
          err instanceof ControlPlaneApiError
            ? err.message
            : 'We could not load platform audit events.',
        );
      } finally {
        if (sequence === loadSequence.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();

    void loadAudit(
      appliedFilters,
      page,
      perPage,
      controller.signal,
    );

    return () => controller.abort();
  }, [appliedFilters, loadAudit, page, perPage]);

  function updateFilter<K extends keyof AuditFilters>(
    key: K,
    value: AuditFilters[K],
  ) {
    setDraftFilters((current) => ({ ...current, [key]: value }));
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice('');
    setPage(1);
    setAppliedFilters({ ...draftFilters });
  }

  function resetFilters() {
    setNotice('');
    setDraftFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setPage(1);
  }

  async function exportAudit() {
    if (exporting) return;

    setExporting(true);
    setError('');
    setNotice('');

    // Capture the filters at the time the export starts. A later filter
    // change must not alter which data this export represents.
    const exportFilters = { ...appliedFilters };

    try {
      const params = buildAuditParams(exportFilters);
      const query = params.toString();

      const { blob, filename, truncated } = await controlPlaneDownload(
        `/audit/export${query ? `?${query}` : ''}`,
      );

      saveBlob(blob, filename);

      setNotice(
        truncated
          ? 'The audit export was truncated at 10,000 events. Narrow the filters or date range to export a smaller result set. The download is recorded in the platform audit log.'
          : 'Audit export prepared. The download is recorded in the platform audit log.',
      );
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not export platform audit events.',
      );
    } finally {
      setExporting(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / perPage));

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
            onClick={() => void loadAudit(appliedFilters, page, perPage)}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      <Card zone="calm" className="space-y-4">
        <form onSubmit={applyFilters} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id="audit-action-filter"
              label="Exact action"
              optional
              placeholder="e.g. admin.staff.invited"
              value={draftFilters.action}
              onChange={(event) =>
                updateFilter('action', event.target.value)
              }
            />

            <BaggSelect
              label="Outcome"
              value={draftFilters.outcome}
              options={OUTCOME_OPTIONS}
              onChange={(value) => updateFilter('outcome', value)}
              disabled={loading}
            />

            <TextField
              id="audit-target-type-filter"
              label="Target type"
              optional
              placeholder="e.g. workspace"
              value={draftFilters.targetType}
              onChange={(event) =>
                updateFilter('targetType', event.target.value)
              }
            />

            <TextField
              id="audit-target-id-filter"
              label="Target ID"
              optional
              value={draftFilters.targetId}
              onChange={(event) =>
                updateFilter('targetId', event.target.value)
              }
            />

            <BaggSelect
              label="Actor type"
              value={draftFilters.actorType}
              options={ACTOR_TYPE_OPTIONS}
              onChange={(value) => updateFilter('actorType', value)}
              disabled={loading}
            />

            <TextField
              id="audit-actor-id-filter"
              label="Actor ID"
              optional
              value={draftFilters.actorId}
              onChange={(event) =>
                updateFilter('actorId', event.target.value)
              }
            />

            <TextField
              id="audit-correlation-filter"
              label="Correlation ID"
              optional
              value={draftFilters.correlationId}
              onChange={(event) =>
                updateFilter('correlationId', event.target.value)
              }
            />

            <div className="grid grid-cols-2 gap-3">
              <DateField
                id="audit-from-date"
                label="From"
                optional
                value={draftFilters.fromDate}
                onChange={(event) =>
                  updateFilter('fromDate', event.target.value)
                }
                disabled={loading}
              />

              <DateField
                id="audit-to-date"
                label="To"
                optional
                value={draftFilters.toDate}
                onChange={(event) =>
                  updateFilter('toDate', event.target.value)
                }
                disabled={loading}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={loading}>
              Apply filters
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={resetFilters}
              disabled={loading}
            >
              Reset
            </Button>
            <Button
              type="button"
              variant="outline"
              loading={exporting}
              disabled={loading || exporting}
              onClick={() => void exportAudit()}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </Button>
          </div>
        </form>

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
          <>
            <p className="text-caption text-text-muted">
              {total} matching{' '}
              {total === 1 ? 'event' : 'events'}.
            </p>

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
                    {new Date(event.occurred_at).toLocaleString(
                      'en-GB',
                    )}
                    {event.correlation_id
                      ? ` · Request ${event.correlation_id}`
                      : ''}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}

        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          perPage={perPage}
          perPageOptions={[25, 50, 100]}
          onPageChange={setPage}
          onPerPageChange={(value) => {
            setPerPage(value);
            setPage(1);
          }}
        />
      </Card>
    </PageContainer>
  );
}
