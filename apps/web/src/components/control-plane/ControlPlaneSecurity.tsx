'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertOctagon,
  Loader2,
  RefreshCw,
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

type SecurityOverview = {
  incidents: Array<{
    id: string;
    title: string;
    summary: string;
    severity: string;
    status: string;
    target_type: string;
    target_id: string;
    assigned_to_admin_id: string | null;
    assigned_to_email: string | null;
    resolution_notes: string | null;
    created_at: string;
  }>;
  security_events: Array<{
    id: string;
    user_id: string | null;
    workspace_id: string | null;
    event_type: string;
    outcome: string;
    risk_level: string;
    ip_address: string | null;
    correlation_id: string | null;
    created_at: string;
  }>;
  staff_alerts: Array<{
    id: string;
    action: string;
    outcome: string;
    target_type: string;
    target_id: string;
    reason: string | null;
    occurred_at: string;
  }>;
  abuse_reports: Array<{
    id: string;
    workspace_id: string;
    invoice_id: string;
    reporter_email: string | null;
    reason: string;
    status: string;
    workspace_restricted: boolean;
    created_at: string;
  }>;
  locked_staff: Array<{
    admin_user_id: string;
    email: string;
    full_name: string;
    locked_until: string;
  }>;
  assignees: Array<{
    id: string;
    email: string;
    full_name: string;
  }>;
};

const SEVERITY_OPTIONS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

const TARGET_TYPE_OPTIONS = [
  { value: 'customer_user', label: 'Customer user' },
  { value: 'admin_user', label: 'Staff user' },
  { value: 'workspace', label: 'Workspace' },
  { value: 'system', label: 'System' },
];

const INTERVENTION_TARGET_OPTIONS = [
  { value: 'customer_user', label: 'Customer user' },
  { value: 'admin_user', label: 'Staff user' },
];

export function ControlPlaneSecurity() {
  const [data, setData] = useState<SecurityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [severity, setSeverity] = useState('high');
  const [targetType, setTargetType] = useState('customer_user');
  const [targetId, setTargetId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [createBusy, setCreateBusy] = useState(false);

  const [triageBusyId, setTriageBusyId] = useState('');
  const [triageNotes, setTriageNotes] = useState('');

  const [intTargetType, setIntTargetType] = useState('customer_user');
  const [intTargetId, setIntTargetId] = useState('');
  const [intReason, setIntReason] = useState('');
  const [intBusy, setIntBusy] = useState('');
  const stepUp = useControlPlaneStepUp();

  const loadSecurity = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const result = await controlPlaneGetJson<SecurityOverview>(
        '/security/overview',
      );
      setData(result);
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not load the Security Control Plane.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  async function createIncident(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createBusy) return;

    setCreateBusy(true);
    setError('');
    setNotice('');

    try {
      await controlPlanePostJson('/security/incidents', {
        title: title.trim(),
        summary: summary.trim(),
        severity,
        target_type: targetType,
        target_id: targetId.trim(),
        assigned_to_admin_id: assigneeId || null,
      });
      setTitle('');
      setSummary('');
      setTargetId('');
      setNotice('Security incident opened and recorded in the audit log.');
      await loadSecurity();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not open that security incident.',
      );
    } finally {
      setCreateBusy(false);
    }
  }

  async function updateIncident(
    incidentId: string,
    status: 'investigating' | 'escalated' | 'resolved',
  ) {
    if (triageBusyId) return;
    setTriageBusyId(incidentId);
    setError('');
    setNotice('');

    try {
      await controlPlanePostJson(
        `/security/incidents/${incidentId}/triage`,
        {
          status,
          resolution_notes: triageNotes.trim() || null,
        },
      );
      setTriageNotes('');
      setNotice(`Incident updated to ${status}.`);
      await loadSecurity();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not update that incident.',
      );
    } finally {
      setTriageBusyId('');
    }
  }

  async function runIntervention(
    kind: 'sessions/revoke' | 'accounts/suspend',
  ) {
    if (intBusy) return;
    if (!intTargetId.trim() || intReason.trim().length < 5) {
      setError(
        'Provide a target ID and a reason of at least 5 characters.',
      );
      return;
    }

    if (
      kind === 'accounts/suspend' &&
      !window.confirm(
        `Suspend ${intTargetType.replace('_', ' ')} ${intTargetId.trim()} and revoke all active sessions?`,
      )
    ) {
      return;
    }

    setIntBusy(kind);
    setError('');
    setNotice('');

    try {
      const purpose =
        kind === 'sessions/revoke'
          ? 'security.sessions.revoke'
          : 'security.accounts.suspend';

      const proof = await stepUp.request({
        purpose,
        actionLabel:
          kind === 'sessions/revoke'
            ? 'revoke every active session for this target'
            : `suspend ${intTargetType.replace('_', ' ')} ${intTargetId.trim()}`,
      });

      if (!proof) return;

      const res = await controlPlanePostJson<{ message: string }>(
        `/security/${kind}`,
        {
          target_type: intTargetType,
          target_id: intTargetId.trim(),
          reason: intReason.trim(),
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );
      setNotice(res.message);
      setIntReason('');
      await loadSecurity();
    } catch (err) {
      setError(
        err instanceof ControlPlaneApiError
          ? err.message
          : 'We could not run that security intervention.',
      );
    } finally {
      setIntBusy('');
    }
  }

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Security Control Plane"
        title="Security & incidents"
        description="Monitor risk-classified security events, triage and escalate incidents, and execute audited session or account interventions."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadSecurity()}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card zone="calm" className="space-y-4">
          <div className="flex items-start gap-2">
            <AlertOctagon
              className="mt-0.5 h-5 w-5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-title-s font-extrabold">
                Open security incident
              </h2>
              <p className="text-body text-text-soft">
                Track investigations, escalations, and resolutions.
              </p>
            </div>
          </div>

          <form onSubmit={createIncident} className="space-y-3">
            <TextField
              id="sec-inc-title"
              label="Incident title"
              required
              minLength={3}
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={createBusy}
            />
            <TextField
              id="sec-inc-summary"
              label="Summary"
              required
              minLength={5}
              maxLength={2000}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              disabled={createBusy}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <BaggSelect
                label="Severity"
                value={severity}
                options={SEVERITY_OPTIONS}
                onChange={setSeverity}
                disabled={createBusy}
              />
              <BaggSelect
                label="Target type"
                value={targetType}
                options={TARGET_TYPE_OPTIONS}
                onChange={setTargetType}
                disabled={createBusy}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                id="sec-inc-target"
                label="Target ID"
                required
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                disabled={createBusy}
              />
              <BaggSelect
                label="Assign to"
                value={assigneeId}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...(data?.assignees.map((member) => ({
                    value: member.id,
                    label: member.email,
                  })) ?? []),
                ]}
                onChange={setAssigneeId}
                disabled={createBusy}
              />
            </div>
            <Button type="submit" loading={createBusy}>
              Open incident
            </Button>
          </form>
        </Card>

        <Card zone="calm" className="space-y-4">
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 h-5 w-5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-title-s font-extrabold">
                Direct intervention
              </h2>
              <p className="text-body text-text-soft">
                Immediately revoke sessions or suspend a compromised
                customer or staff identity.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <BaggSelect
                label="Identity type"
                value={intTargetType}
                options={INTERVENTION_TARGET_OPTIONS}
                onChange={setIntTargetType}
                disabled={intBusy !== ''}
              />
              <TextField
                id="sec-int-target"
                label="Target ID"
                required
                value={intTargetId}
                onChange={(event) => setIntTargetId(event.target.value)}
                disabled={intBusy !== ''}
              />
            </div>
            <TextField
              id="sec-int-reason"
              label="Intervention reason"
              required
              minLength={5}
              maxLength={500}
              value={intReason}
              onChange={(event) => setIntReason(event.target.value)}
              disabled={intBusy !== ''}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                loading={intBusy === 'sessions/revoke'}
                disabled={intBusy !== ''}
                onClick={() => void runIntervention('sessions/revoke')}
              >
                Revoke sessions
              </Button>
              <Button
                type="button"
                variant="danger"
                loading={intBusy === 'accounts/suspend'}
                disabled={intBusy !== ''}
                onClick={() => void runIntervention('accounts/suspend')}
              >
                Suspend account
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {loading ? (
        <Card zone="calm">
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading security telemetry…
          </p>
        </Card>
      ) : data ? (
        <div className="space-y-6">
          <Card zone="calm" className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              <h2 className="text-title-s font-extrabold">
                Security incidents ({data.incidents.length})
              </h2>
            </div>

            <TextField
              id="sec-triage-notes"
              label="Triage / resolution notes"
              optional
              maxLength={2000}
              value={triageNotes}
              onChange={(event) => setTriageNotes(event.target.value)}
            />

            {data.incidents.length === 0 ? (
              <p className="text-body text-text-muted">
                No security incidents recorded.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.incidents.map((inc) => (
                  <li
                    key={inc.id}
                    className="space-y-2 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-extrabold">
                        {inc.title}{' '}
                        <span className="ml-1 border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption uppercase">
                          {inc.severity} · {inc.status}
                        </span>
                      </p>
                      <span className="text-caption text-text-muted">
                        {inc.target_type}: {inc.target_id}
                        {inc.assigned_to_email
                          ? ` · Assignee: ${inc.assigned_to_email}`
                          : ''}
                      </span>
                    </div>
                    <p className="text-body text-text-soft">
                      {inc.summary}
                    </p>
                    {inc.status !== 'resolved' && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={triageBusyId === inc.id}
                          disabled={triageBusyId !== ''}
                          onClick={() =>
                            void updateIncident(inc.id, 'investigating')
                          }
                        >
                          Investigating
                        </Button>
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={triageBusyId === inc.id}
                          disabled={triageBusyId !== ''}
                          onClick={() =>
                            void updateIncident(inc.id, 'escalated')
                          }
                        >
                          Escalate
                        </Button>
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={triageBusyId === inc.id}
                          disabled={triageBusyId !== ''}
                          onClick={() =>
                            void updateIncident(inc.id, 'resolved')
                          }
                        >
                          Resolve
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Risk-classified security events ({data.security_events.length})
            </h2>
            {data.security_events.length === 0 ? (
              <p className="text-body text-text-muted">
                No recent security events.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.security_events.map((evt) => (
                  <li
                    key={evt.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-brut-thin border-ink bg-surface p-3"
                  >
                    <div>
                      <p className="font-extrabold">
                        {evt.event_type} ({evt.outcome})
                      </p>
                      <p className="text-caption text-text-muted">
                        User: {evt.user_id || '—'} · IP:{' '}
                        {evt.ip_address || '—'}
                      </p>
                    </div>
                    <span className="border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption font-bold uppercase">
                      Risk: {evt.risk_level}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card zone="calm" className="space-y-3">
            <h2 className="text-title-s font-extrabold">
              Staff alerts ({data.staff_alerts.length}) · Locked staff (
              {data.locked_staff.length}) · Abuse reports (
              {data.abuse_reports.length})
            </h2>
            {data.staff_alerts.length === 0 &&
            data.locked_staff.length === 0 &&
            data.abuse_reports.length === 0 ? (
              <p className="text-body text-text-muted">
                No active staff alerts, locked accounts, or abuse
                reports.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.locked_staff.map((item) => (
                  <li
                    key={item.admin_user_id}
                    className="border-brut-thin border-ink bg-peach/30 p-3 text-body"
                  >
                    <strong>Locked staff:</strong> {item.email} (until{' '}
                    {new Date(item.locked_until).toLocaleString('en-GB')}
                    )
                  </li>
                ))}
                {data.abuse_reports.map((rep) => (
                  <li
                    key={rep.id}
                    className="border-brut-thin border-ink bg-surface p-3 text-body"
                  >
                    <strong>Abuse report ({rep.status}):</strong>{' '}
                    Workspace {rep.workspace_id} — {rep.reason}
                  </li>
                ))}
                {data.staff_alerts.map((alert) => (
                  <li
                    key={alert.id}
                    className="border-brut-thin border-ink bg-surface p-3 text-body"
                  >
                    <strong>{alert.action}</strong> ({alert.outcome}) ·{' '}
                    {alert.target_type} {alert.target_id}
                    {alert.reason ? ` — ${alert.reason}` : ''}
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
