'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, Loader2, RefreshCw } from 'lucide-react';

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

export function ControlPlaneOperations() {
  const [data, setData] =
    useState<BackgroundOperationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOperations = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const result =
        await controlPlaneGetJson<BackgroundOperationsResponse>(
          '/operations/background',
        );
      setData(result);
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

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Operations"
        title="Background workers"
        description="Live health of required background workers and queues."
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
        </div>
      ) : null}
    </PageContainer>
  );
}
