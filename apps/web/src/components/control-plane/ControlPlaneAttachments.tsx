'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import {
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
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
  controlPlanePostJson,
} from '@/lib/control-plane-api';
import { useControlPlaneStepUp } from './ControlPlaneStepUp';

type AttachmentItem = {
  id: string;
  workspace_id: string;
  entity_type: string;
  entity_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256_hex: string;
  storage_key: string;
  status: string;
  access_policy: string;
  retention_until: string | null;
  quarantine_reason: string | null;
  created_at: string;
};

type AttachmentsResponse = {
  attachments: AttachmentItem[];
  policy: {
    allowed_content_types: string[];
    max_size_bytes: number;
  };
};

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'quarantined', label: 'Quarantined' },
  { value: 'archived', label: 'Archived' },
  { value: 'deleted', label: 'Deleted' },
];

const POLICY_OPTIONS = [
  { value: 'workspace_private', label: 'Workspace private' },
  { value: 'restricted_staff', label: 'Restricted staff' },
  { value: 'public_token', label: 'Public token' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ControlPlaneAttachments() {
  const [data, setData] = useState<AttachmentsResponse | null>(null);
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reason, setReason] = useState('');
  const [policyById, setPolicyById] = useState<Record<string, string>>(
    {},
  );
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const stepUp = useControlPlaneStepUp();

  const loadAttachments = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());
      if (statusFilter) params.set('status', statusFilter);
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const result = await controlPlaneGetJson<AttachmentsResponse>(
        `/attachments${suffix}`,
      );
      setData(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load attachments.',
      );
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, statusFilter]);

  useEffect(() => {
    void loadAttachments();
  }, [loadAttachments]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedQuery(queryInput);
  }

  async function runAction(
    attachment: AttachmentItem,
    action: 'quarantine' | 'release' | 'policy',
  ) {
    if (busyKey) return;

    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      setError('Enter a reason of at least 5 characters first.');
      return;
    }

    setBusyKey(`${attachment.id}:${action}`);
    setError('');
    setNotice('');

    try {
      const purpose =
        action === 'quarantine'
          ? 'attachments.quarantine'
          : action === 'release'
            ? 'attachments.release'
            : 'attachments.policy.manage';

      const proof = await stepUp.request({
        purpose,
        actionLabel:
          action === 'quarantine'
            ? `quarantine ${attachment.filename}`
            : action === 'release'
              ? `release ${attachment.filename} from quarantine`
              : `change the access policy for ${attachment.filename}`,
      });

      if (!proof) return;

      const body =
        action === 'policy'
          ? {
              access_policy:
                policyById[attachment.id] || attachment.access_policy,
              reason: trimmed,
            }
          : { reason: trimmed };

      await controlPlanePostJson(
        `/attachments/${attachment.id}/${action}`,
        body,
        { 'X-Admin-Step-Up-Proof': proof },
      );
      setNotice(
        action === 'quarantine'
          ? `Quarantined ${attachment.filename}.`
          : action === 'release'
            ? `Released ${attachment.filename}.`
            : `Updated access policy for ${attachment.filename}.`,
      );
      setReason('');
      await loadAttachments();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not update that attachment.',
      );
    } finally {
      setBusyKey('');
    }
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Storage governance"
        title="Attachments & quarantine"
        description="Inspect registered attachments, enforce access and retention policies, and quarantine or release suspicious files."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadAttachments()}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {data?.policy && (
        <Card zone="calm" className="space-y-1 text-body">
          <p className="font-extrabold">Validation &amp; upload policy</p>
          <p className="text-caption text-text-soft">
            Max size: {formatBytes(data.policy.max_size_bytes)} · Allowed
            MIME types: {data.policy.allowed_content_types.join(', ')}
          </p>
        </Card>
      )}

      <Card zone="calm" className="space-y-4">
        <form
          onSubmit={submitSearch}
          className="grid gap-3 sm:grid-cols-[1fr_200px_auto] sm:items-end"
        >
          <TextField
            id="attachment-search"
            label="Search attachments"
            optional
            placeholder="Filename, workspace ID, entity ID, or attachment ID"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
          />
          <BaggSelect
            label="Status"
            value={statusFilter}
            options={STATUS_OPTIONS}
            onChange={setStatusFilter}
            disabled={loading}
          />
          <Button type="submit" disabled={loading}>
            <Search className="h-4 w-4" aria-hidden="true" />
            Search
          </Button>
        </form>

        <TextField
          id="attachment-action-reason"
          label="Action reason"
          optional
          maxLength={500}
          hint="Required for quarantine, release, and policy updates (minimum 5 characters)."
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />

        {loading ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading attachments…
          </p>
        ) : !data || data.attachments.length === 0 ? (
          <p className="text-body text-text-muted">
            No attachments match this filter.
          </p>
        ) : (
          <ul className="space-y-3">
            {data.attachments.map((item) => (
              <li
                key={item.id}
                className="space-y-3 border-brut-thin border-ink bg-surface p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-extrabold">
                      <Paperclip
                        className="h-4 w-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{item.filename}</span>
                      <span className="border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption uppercase">
                        {item.status}
                      </span>
                    </p>
                    <p className="text-caption text-text-soft">
                      {item.content_type} · {formatBytes(item.size_bytes)}{' '}
                      · {item.entity_type} ({item.entity_id}) · Workspace{' '}
                      {item.workspace_id}
                    </p>
                    <p className="text-caption text-text-muted">
                      Policy: {item.access_policy} · Key:{' '}
                      {item.storage_key}
                    </p>
                    {item.quarantine_reason && (
                      <p className="text-body text-danger">
                        Quarantine reason: {item.quarantine_reason}
                      </p>
                    )}
                  </div>
                </div>

                {item.status !== 'deleted' && (
                  <div className="flex flex-wrap items-end gap-2">
                    {item.status === 'quarantined' ? (
                      <Button
                        type="button"
                        size="md"
                        variant="outline"
                        loading={busyKey === `${item.id}:release`}
                        disabled={busyKey !== ''}
                        onClick={() => void runAction(item, 'release')}
                      >
                        <ShieldCheck
                          className="h-4 w-4"
                          aria-hidden="true"
                        />
                        Release
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="md"
                        variant="danger"
                        loading={busyKey === `${item.id}:quarantine`}
                        disabled={busyKey !== ''}
                        onClick={() =>
                          void runAction(item, 'quarantine')
                        }
                      >
                        <ShieldAlert
                          className="h-4 w-4"
                          aria-hidden="true"
                        />
                        Quarantine
                      </Button>
                    )}

                    <div className="w-52">
                      <BaggSelect
                        label="Access policy"
                        value={
                          policyById[item.id] || item.access_policy
                        }
                        options={POLICY_OPTIONS}
                        onChange={(value) =>
                          setPolicyById((prev) => ({
                            ...prev,
                            [item.id]: value,
                          }))
                        }
                        disabled={busyKey !== ''}
                      />
                    </div>

                    <Button
                      type="button"
                      size="md"
                      variant="outline"
                      loading={busyKey === `${item.id}:policy`}
                      disabled={busyKey !== ''}
                      onClick={() => void runAction(item, 'policy')}
                    >
                      Save policy
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {stepUp.dialog}
    </PageContainer>
  );
}
