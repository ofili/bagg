'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import Link from 'next/link';
import { Building2, Loader2, RefreshCw, Search } from 'lucide-react';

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
} from '@/lib/control-plane-api';

type WorkspaceListItem = {
  id: string;
  name: string;
  business_name: string;
  country: string;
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
};

export function ControlPlaneWorkspaces() {
  const [workspaces, setWorkspaces] = useState<WorkspaceListItem[]>(
    [],
  );
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (appliedQuery.trim()) {
        params.set('q', appliedQuery.trim());
      }
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const result = await controlPlaneGetJson<WorkspaceListItem[]>(
        `/workspaces${suffix}`,
      );
      setWorkspaces(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load workspaces.',
      );
    } finally {
      setLoading(false);
    }
  }, [appliedQuery]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedQuery(queryInput);
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Tenants"
        title="Workspaces"
        description="Look up customer workspaces, inspect subscription and entitlement state, and manage temporary entitlement overrides."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadWorkspaces()}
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
          className="flex flex-wrap items-end gap-3"
        >
          <div className="min-w-0 flex-1">
            <TextField
              id="workspace-search"
              label="Search workspaces"
              optional
              placeholder="Workspace ID, business name, or owner email"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={loading}>
            <Search className="h-4 w-4" aria-hidden="true" />
            Search
          </Button>
        </form>

        {loading ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading workspaces…
          </p>
        ) : workspaces.length === 0 ? (
          <p className="text-body text-text-muted">
            No workspaces match this search.
          </p>
        ) : (
          <ul className="space-y-3">
            {workspaces.map((workspace) => (
              <li
                key={workspace.id}
                className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 font-extrabold">
                    <Building2
                      className="h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{workspace.business_name}</span>
                    <span className="border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption font-bold uppercase">
                      {workspace.tier}
                    </span>
                  </p>
                  <p className="text-body text-text-soft">
                    Owner: {workspace.owner.email}
                    {workspace.owner.full_name
                      ? ` (${workspace.owner.full_name})`
                      : ''}
                  </p>
                  <p className="text-caption text-text-muted">
                    {workspace.id} · {workspace.country} /{' '}
                    {workspace.default_currency} ·{' '}
                    {workspace.onboarding_completed
                      ? 'Onboarded'
                      : 'Onboarding incomplete'}
                  </p>
                </div>

                <Link
                  href={`/control/workspaces/${workspace.id}`}
                  className="inline-flex min-h-11 items-center rounded-btn border-brut border-ink bg-surface px-4 text-sm font-bold text-text shadow-brut hover:bg-surface-tint"
                >
                  Inspect workspace
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
