'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import Link from 'next/link';
import { Loader2, RefreshCw, Search, User } from 'lucide-react';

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

type CustomerListItem = {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  workspace_count: number;
};

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
];

export function ControlPlaneCustomers() {
  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (appliedQuery.trim()) {
        params.set('q', appliedQuery.trim());
      }
      if (statusFilter) {
        params.set('status', statusFilter);
      }
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const result = await controlPlaneGetJson<CustomerListItem[]>(
        `/customers${suffix}`,
      );
      setCustomers(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load customers.',
      );
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, statusFilter]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedQuery(queryInput);
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Tenants"
        title="Customers"
        description="Search customer accounts, inspect workspace ownership and active sessions, and perform support interventions."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadCustomers()}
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
              id="customer-search"
              label="Search customers"
              optional
              placeholder="Customer email, full name, or ID"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
            />
          </div>
          <div className="w-full sm:w-48">
            <BaggSelect
              label="Status"
              value={statusFilter}
              options={STATUS_OPTIONS}
              onChange={setStatusFilter}
              disabled={loading}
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
            Loading customers…
          </p>
        ) : customers.length === 0 ? (
          <p className="text-body text-text-muted">
            No customers match this search.
          </p>
        ) : (
          <ul className="space-y-3">
            {customers.map((customer) => (
              <li
                key={customer.id}
                className="flex flex-wrap items-center justify-between gap-3 border-brut-thin border-ink bg-surface p-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 font-extrabold">
                    <User
                      className="h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{customer.full_name || customer.email}</span>
                    <span
                      className={`border-brut-thin border-ink px-2 py-0.5 text-caption font-bold uppercase ${
                        customer.is_active
                          ? 'bg-leaf/20 text-text'
                          : 'bg-peach text-text'
                      }`}
                    >
                      {customer.is_active ? 'Active' : 'Suspended'}
                    </span>
                  </p>
                  <p className="text-body text-text-soft">
                    {customer.email}
                  </p>
                  <p className="text-caption text-text-muted">
                    {customer.id} · {customer.workspace_count}{' '}
                    {customer.workspace_count === 1
                      ? 'workspace'
                      : 'workspaces'}
                  </p>
                </div>

                <Link
                  href={`/control/customers/${customer.id}`}
                  className="inline-flex min-h-11 items-center rounded-btn border-brut border-ink bg-surface px-4 text-sm font-bold text-text shadow-brut hover:bg-surface-tint"
                >
                  Inspect customer
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
