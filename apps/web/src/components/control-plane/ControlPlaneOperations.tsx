'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, Loader2, RefreshCw, RotateCcw } from 'lucide-react';

import {
  Alert,
  Button,
  Card,
  PageContainer,
  PageHeader,
} from '@/components/ui';
import {
  ControlPlaneApiError,
  controlPlaneGetJson,
  controlPlanePostJson,
} from '@/lib/control-plane-api';

type WorkerHealth = {
  status?: string;
  last_heartbeat_at?: string | null;
  lag_seconds?: number | null;
};

type BackgroundOperationsResponse = {
  status: string;
  generated_at: string;
  workers: {
    required: string[];
    health: Record<string, WorkerHealth>;
  };
  queues?: Record<string, unknown>;
};

type FailedEmail = {
  id: string;
  message_type: string;
  aggregate_id: string;
  status: string;
  attempts: number;
  last_error_code: string | null;
  failed_at: string | null;
  created_at: string;
};

type FailedDocumentJob = {
  id: string;
  workspace_id: string;
  document_type: string;
  source_id: string;
  status: string;
  attempts: number;
  last_error_code: string | null;
  created_at: string;
};

type OperationsFailuresResponse = {
  emails: FailedEmail[];
  document_jobs: FailedDocumentJob[];
};

export function ControlPlaneOperations() {
  const [data, setData] =
    useState<BackgroundOperationsResponse | null>(null);
  const [failures, setFailures] =
    useState<OperationsFailuresResponse>({
      emails: [],
      document_jobs: [],
    });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retryKey, setRetryKey] = useState('');

  const loadOperations = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const [result, failureResult] = await Promise.all([
        controlPlaneGetJson<BackgroundOperationsResponse>(
          '/operations/background',
        ),
        controlPlaneGetJson<OperationsFailuresResponse>(
          '/operations/failures',
        ).catch(() => ({ emails: [], document_jobs: [] })),
      ]);
      setData(result);
      setFailures(failureResult);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load background operations.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOperations();
  }, [loadOperations]);

  async function retryItem(path: string, key: string) {
    if (retryKey) return;
    setRetryKey(key);
    setError('');
    setNotice('');

    try {
      const response = await controlPlanePostJson<{ message: string }>(
        path,
      );
      setNotice(response.message);
      await loadOperations();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not queue that retry.',
      );
    } finally {
      setRetryKey('');
    }
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Operations"
        title="Background workers & triage"
        description="Live health of required background workers and retry queues for failed communications and document jobs."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadOperations()}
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
            Loading worker diagnostics…
          </p>
        </Card>
      ) : data ? (
        <div className="space-y-4">
          <Card zone="calm" className="space-y-2">
            <div className="flex items-center gap-2">
              <Activity className="h-5 w-5" aria-hidden="true" />
              <h2 className="text-title-s font-extrabold">
                Overall status:{' '}
                <span className="uppercase">{data.status}</span>
              </h2>
            </div>
            <p className="text-caption text-text-muted">
              Generated at{' '}
              {new Date(data.generated_at).toLocaleString('en-GB')}
            </p>
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Required workers
            </h2>
            <ul className="grid gap-3 sm:grid-cols-3">
              {data.workers.required.map((name) => {
                const info = data.workers.health?.[name] ?? {};

                return (
                  <li
                    key={name}
                    className="border-brut-thin border-ink bg-surface p-3"
                  >
                    <p className="font-extrabold capitalize">{name}</p>
                    <p className="text-body text-text-soft">
                      Status: {info.status || 'unknown'}
                    </p>
                    {info.last_heartbeat_at && (
                      <p className="text-caption text-text-muted">
                        Last heartbeat:{' '}
                        {new Date(
                          info.last_heartbeat_at,
                        ).toLocaleString('en-GB')}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Failed communications ({failures.emails.length})
            </h2>
            {failures.emails.length === 0 ? (
              <p className="text-body text-text-muted">
                No failed email deliveries in the outbox.
              </p>
            ) : (
              <ul className="space-y-2">
                {failures.emails.map((email) => (
                  <li
                    key={email.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div className="space-y-0.5">
                      <p className="font-extrabold">
                        {email.message_type}{' '}
                        <span className="text-caption font-normal text-text-muted">
                          ({email.id})
                        </span>
                      </p>
                      <p className="text-caption text-text-soft">
                        Attempts: {email.attempts}
                        {email.last_error_code
                          ? ` · Error: ${email.last_error_code}`
                          : ''}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="md"
                      variant="outline"
                      loading={retryKey === `email:${email.id}`}
                      disabled={retryKey !== ''}
                      onClick={() =>
                        void retryItem(
                          `/operations/communications/${email.id}/retry`,
                          `email:${email.id}`,
                        )
                      }
                    >
                      <RotateCcw
                        className="h-4 w-4"
                        aria-hidden="true"
                      />
                      Retry email
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Failed document jobs ({failures.document_jobs.length})
            </h2>
            {failures.document_jobs.length === 0 ? (
              <p className="text-body text-text-muted">
                No failed PDF generation jobs.
              </p>
            ) : (
              <ul className="space-y-2">
                {failures.document_jobs.map((job) => (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div className="space-y-0.5">
                      <p className="font-extrabold capitalize">
                        {job.document_type} · {job.source_id}
                      </p>
                      <p className="text-caption text-text-soft">
                        Workspace {job.workspace_id} · Attempts:{' '}
                        {job.attempts}
                        {job.last_error_code
                          ? ` · Error: ${job.last_error_code}`
                          : ''}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="md"
                      variant="outline"
                      loading={retryKey === `job:${job.id}`}
                      disabled={retryKey !== ''}
                      onClick={() =>
                        void retryItem(
                          `/operations/jobs/${job.id}/retry`,
                          `job:${job.id}`,
                        )
                      }
                    >
                      <RotateCcw
                        className="h-4 w-4"
                        aria-hidden="true"
                      />
                      Retry job
                    </Button>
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
