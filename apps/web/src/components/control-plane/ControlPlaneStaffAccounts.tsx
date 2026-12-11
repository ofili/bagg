'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import {
  Loader2,
  MailPlus,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserX,
} from 'lucide-react';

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

type StaffPrincipal = {
  id: string;
  email: string;
  full_name: string;
  status: string;
};

type StaffAccount = {
  id: string;
  email: string;
  full_name: string;
  status: string;
  invited_at: string;
  activated_at: string | null;
  suspended_at: string | null;
  disabled_at: string | null;
  created_at: string;
  roles: string[];
};

type Message = {
  message: string;
};

type RoleOption = {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
};

type StaffAccess = {
  roles: string[];
  permissions: string[];
  platform: {
    roles: string[];
    permissions: string[];
  };
  workspaces: Array<{
    workspace_id: string;
    roles: string[];
    permissions: string[];
  }>;
};

type RoleAssignment = {
  id: string;
  admin_user_id: string;
  role_id: string;
  scope_type: string;
  scope_id: string | null;
  reason: string;
  assigned_at: string;
  expires_at: string | null;
  revoked_at: string | null;
};

const ROLE_OPTIONS = [
  { value: 'support', label: 'Customer Operations' },
  { value: 'operations', label: 'Engineering Operations' },
  { value: 'finance', label: 'Finance Operations' },
  { value: 'security', label: 'Security Operations' },
  { value: 'analyst', label: 'Read-only Analyst' },
  { value: 'platform_admin', label: 'Platform Administrator' },
  { value: 'platform_owner', label: 'Platform Owner' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'invited', label: 'Invited' },
  { value: 'pending_activation', label: 'Pending activation' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'disabled', label: 'Disabled' },
];

const STATUS_STYLES: Record<string, string> = {
  invited: 'bg-surface-tint text-text',
  pending_activation: 'bg-sun/30 text-text',
  active: 'bg-leaf/20 text-text',
  suspended: 'bg-peach text-text',
  disabled: 'bg-danger/15 text-text',
};

const STAFF_ACTION_STEP_UP: Record<
  string,
  { purpose: string; label: (email: string) => string }
> = {
  'invitation/resend': {
    purpose: 'staff.accounts.invitation.resend',
    label: (email) => `resend the activation link to ${email}`,
  },
  reset: {
    purpose: 'staff.accounts.reset',
    label: (email) =>
      `clear credentials for ${email} and send a new activation link`,
  },
  'password-reset': {
    purpose: 'staff.credentials.reset',
    label: (email) => `send a password reset link to ${email}`,
  },
  unlock: {
    purpose: 'staff.credentials.unlock',
    label: (email) => `clear the password lock for ${email}`,
  },
  suspend: {
    purpose: 'security.accounts.suspend',
    label: (email) => `suspend ${email} and end their sessions`,
  },
  reactivate: {
    purpose: 'security.accounts.reinstate',
    label: (email) => `restore access for ${email}`,
  },
  disable: {
    purpose: 'security.accounts.disable',
    label: (email) => `permanently disable ${email}`,
  },
};

const STATUS_LABELS: Record<string, string> = {
  invited: 'Invited',
  pending_activation: 'Pending activation',
  active: 'Active',
  suspended: 'Suspended',
  disabled: 'Disabled',
};

function readError(error: unknown, fallback: string) {
  return error instanceof ControlPlaneApiError
    ? error.message
    : fallback;
}

function formatTimestamp(value: string | null) {
  if (!value) return '—';

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return parsed.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ControlPlaneStaffAccounts() {
  const [accounts, setAccounts] = useState<StaffAccount[]>([]);
  const [principal, setPrincipal] = useState<StaffPrincipal | null>(
    null,
  );
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [assignments, setAssignments] = useState<RoleAssignment[]>(
    [],
  );
  const [rolesAvailable, setRolesAvailable] = useState(false);
  const [grantRolesByAccount, setGrantRolesByAccount] = useState<
    Record<string, string>
  >({});
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [actionKey, setActionKey] = useState('');
  const [reason, setReason] = useState('');
  const [accessByAccount, setAccessByAccount] = useState<
    Record<string, StaffAccess>
  >({});
  const [accessLoading, setAccessLoading] = useState('');
  const [accessError, setAccessError] = useState('');
  const stepUp = useControlPlaneStepUp();

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState('support');
  const [inviteReason, setInviteReason] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteNotice, setInviteNotice] = useState('');

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const query = statusFilter
        ? `?status=${encodeURIComponent(statusFilter)}`
        : '';
      const result = await controlPlaneGetJson<StaffAccount[]>(
        `/staff/accounts${query}`,
      );

      setAccounts(result);

      try {
        const [roleList, assignmentList] = await Promise.all([
          controlPlaneGetJson<RoleOption[]>('/staff/roles'),
          controlPlaneGetJson<RoleAssignment[]>(
            '/staff/roles/assignments?active_only=true&limit=200',
          ),
        ]);

        if (Array.isArray(roleList) && Array.isArray(assignmentList)) {
          setRoles(roleList);
          setAssignments(assignmentList);
          setRolesAvailable(true);

          if (roleList.length > 0) {
            setInviteRole((current) =>
              roleList.some((role) => role.key === current)
                ? current
                : roleList[0].key,
            );
          }
        }
      } catch {
        setRolesAvailable(false);
      }
    } catch (err) {
      setError(
        readError(err, 'We could not load the staff directory.'),
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    let cancelled = false;

    async function loadPrincipal() {
      try {
        const result =
          await controlPlaneGetJson<StaffPrincipal>('/auth/me');

        if (!cancelled) {
          setPrincipal(result);
        }
      } catch {
        // The shell already verifies the session; self-action guards are
        // an extra convenience rather than a security boundary.
      }
    }

    void loadPrincipal();

    return () => {
      cancelled = true;
    };
  }, []);

  async function inviteStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (inviteBusy) return;

    setInviteBusy(true);
    setInviteError('');
    setInviteNotice('');

    try {
      const proof = await stepUp.request({
        purpose: 'staff.accounts.invite',
        actionLabel: `invite ${inviteEmail.trim().toLowerCase()} as ${inviteRole}`,
      });

      if (!proof) return;

      const created = await controlPlanePostJson<StaffAccount>(
        '/staff/accounts/invite',
        {
          email: inviteEmail.trim().toLowerCase(),
          full_name: inviteName.trim(),
          role_key: inviteRole,
          reason: inviteReason.trim() || null,
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );

      setInviteNotice(
        `Invitation sent to ${created.email}. They can activate access from the link in their inbox.`,
      );
      setInviteEmail('');
      setInviteName('');
      setInviteReason('');
      await loadAccounts();
    } catch (err) {
      setInviteError(
        readError(err, 'We could not invite that staff member.'),
      );
    } finally {
      setInviteBusy(false);
    }
  }

  async function runAction(
    account: StaffAccount,
    action: string,
    label: string,
    { confirmText }: { confirmText?: string } = {},
  ) {
    if (actionKey) return;

    if (confirmText && !window.confirm(confirmText)) {
      return;
    }

    const key = `${account.id}:${action}`;
    setActionKey(key);
    setError('');
    setNotice('');

    try {
      const protection = STAFF_ACTION_STEP_UP[action];
      if (!protection) {
        throw new Error(`Unsupported staff action: ${action}`);
      }

      const proof = await stepUp.request({
        purpose: protection.purpose,
        actionLabel: protection.label(account.email),
      });

      if (!proof) return;

      const result = await controlPlanePostJson<Message>(
        `/staff/accounts/${account.id}/${action}`,
        { reason: reason.trim() || null },
        { 'X-Admin-Step-Up-Proof': proof },
      );

      setNotice(`${label}: ${result.message}`);
      await loadAccounts();
    } catch (err) {
      setError(
        readError(err, `We could not ${label.toLowerCase()}.`),
      );
    } finally {
      setActionKey('');
    }
  }

  async function grantRole(account: StaffAccount) {
    if (actionKey) return;

    const roleKey =
      grantRolesByAccount[account.id] || roles[0]?.key || 'support';
    const trimmedReason = reason.trim();
    const effectiveReason =
      trimmedReason.length >= 5
        ? trimmedReason
        : `Assigned ${roleKey} role via staff directory.`;

    const key = `${account.id}:role-grant`;
    setActionKey(key);
    setError('');
    setNotice('');

    try {
      const proof = await stepUp.request({
        purpose: 'staff.roles.manage',
        actionLabel: `assign the ${roleKey} role to ${account.email}`,
      });

      if (!proof) return;

      await controlPlanePostJson(
        '/staff/roles/assignments',
        {
          admin_user_id: account.id,
          role_key: roleKey,
          reason: effectiveReason,
          scope_type: 'platform',
        },
        { 'X-Admin-Step-Up-Proof': proof },
      );

      setNotice(`Role ${roleKey} assigned to ${account.email}.`);
      await loadAccounts();
    } catch (err) {
      setError(readError(err, 'We could not assign that role.'));
    } finally {
      setActionKey('');
    }
  }

  async function revokeRoleAssignment(
    account: StaffAccount,
    assignment: RoleAssignment,
    roleLabel: string,
  ) {
    if (actionKey) return;

    if (
      !window.confirm(
        `Revoke ${roleLabel} from ${account.email}?`,
      )
    ) {
      return;
    }

    const trimmedReason = reason.trim();
    const effectiveReason =
      trimmedReason.length >= 5
        ? trimmedReason
        : `Revoked ${roleLabel} via staff directory.`;

    const key = `${account.id}:role-revoke:${assignment.id}`;
    setActionKey(key);
    setError('');
    setNotice('');

    try {
      const proof = await stepUp.request({
        purpose: 'staff.roles.manage',
        actionLabel: `revoke the ${roleLabel} role from ${account.email}`,
      });

      if (!proof) return;

      await controlPlanePostJson(
        `/staff/roles/assignments/${assignment.id}/revoke`,
        { reason: effectiveReason },
        { 'X-Admin-Step-Up-Proof': proof },
      );

      setNotice(`Revoked ${roleLabel} from ${account.email}.`);
      await loadAccounts();
    } catch (err) {
      setError(readError(err, 'We could not revoke that role.'));
    } finally {
      setActionKey('');
    }
  }

  async function toggleAccess(account: StaffAccount) {
    setAccessError('');

    if (accessByAccount[account.id]) {
      setAccessByAccount((current) => {
        const next = { ...current };
        delete next[account.id];
        return next;
      });
      return;
    }

    setAccessLoading(account.id);
    try {
      const result = await controlPlaneGetJson<{
        access: StaffAccess;
      }>(`/staff/roles/access/${account.id}`);

      setAccessByAccount((current) => ({
        ...current,
        [account.id]: result.access,
      }));
    } catch (err) {
      setAccessError(
        readError(
          err,
          `We could not load effective access for ${account.email}.`,
        ),
      );
    } finally {
      setAccessLoading('');
    }
  }

  const inviteRoleOptions =
    roles.length > 0
      ? roles.map((role) => ({
          value: role.key,
          label: role.name || role.key,
        }))
      : ROLE_OPTIONS;

  return (
    <PageContainer width="list">
      <PageHeader
        eyebrow="Platform governance"
        title="Staff accounts"
        description="Invite staff, re-issue activation links, clear password locks, and suspend or disable access. Every change is recorded in the platform audit trail."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadAccounts()}
            disabled={loading}
          >
            <RefreshCw
              className="h-4 w-4"
              aria-hidden="true"
            />
            Refresh
          </Button>
        }
      />

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}
      {accessError && <Alert variant="error">{accessError}</Alert>}

      <Card zone="calm" className="space-y-4">
        <div className="flex items-start gap-3">
          <MailPlus className="mt-0.5 h-5 w-5" aria-hidden="true" />

          <div>
            <h2 className="text-title-s font-extrabold">
              Invite a staff member
            </h2>
            <p className="text-body text-text-soft">
              The invitee receives a one-time activation link and is
              assigned the selected role once they set a password and
              authenticator.
            </p>
          </div>
        </div>

        {inviteError && (
          <Alert variant="error">{inviteError}</Alert>
        )}
        {inviteNotice && (
          <Alert variant="success">{inviteNotice}</Alert>
        )}

        <form onSubmit={inviteStaff} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <EmailField
              id="invite-staff-email"
              label="Staff email"
              required
              autoComplete="email"
              autoCapitalize="none"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              disabled={inviteBusy}
            />

            <TextField
              id="invite-staff-name"
              label="Full name"
              required
              maxLength={120}
              autoComplete="name"
              value={inviteName}
              onChange={(event) => setInviteName(event.target.value)}
              disabled={inviteBusy}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <BaggSelect
              label="Role"
              value={inviteRole}
              options={inviteRoleOptions}
              onChange={setInviteRole}
              disabled={inviteBusy}
              required
            />

            <TextField
              id="invite-staff-reason"
              label="Reason"
              optional
              maxLength={500}
              value={inviteReason}
              onChange={(event) =>
                setInviteReason(event.target.value)
              }
              disabled={inviteBusy}
            />
          </div>

          <Button type="submit" loading={inviteBusy}>
            <MailPlus className="h-4 w-4" aria-hidden="true" />
            Send invitation
          </Button>
        </form>
      </Card>

      <Card zone="calm" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-title-s font-extrabold">
              Staff directory
            </h2>
            <p className="text-body text-text-soft">
              {accounts.length} staff{" "}
              {accounts.length === 1 ? 'account' : 'accounts'} shown.
            </p>
          </div>

          <div className="w-full sm:w-64">
            <BaggSelect
              label="Filter by status"
              value={statusFilter}
              options={STATUS_OPTIONS}
              onChange={setStatusFilter}
              disabled={loading}
            />
          </div>
        </div>

        <TextField
          id="staff-action-reason"
          label="Reason for changes"
          optional
          maxLength={500}
          hint="Recorded with suspend, disable, reset, unlock, and reactivation actions."
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />

        {loading ? (
          <p className="flex items-center gap-2 text-body text-text-muted">
            <Loader2
              className="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            Loading staff accounts…
          </p>
        ) : accounts.length === 0 ? (
          <p className="text-body text-text-muted">
            No staff accounts match this filter.
          </p>
        ) : (
          <ul className="space-y-3">
            {accounts.map((account) => {
              const isSelf = principal?.id === account.id;
              const actionFor = (action: string) =>
                actionKey === `${account.id}:${action}`;

              return (
                <li
                  key={account.id}
                  className="border-brut-thin border-ink bg-surface p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 font-extrabold">
                        {account.full_name}
                        {isSelf && (
                          <span className="border-brut-thin border-ink bg-surface-tint px-2 py-0.5 text-caption font-bold">
                            You
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 text-caption font-bold ${
                            STATUS_STYLES[account.status] ||
                            'bg-surface-tint text-text'
                          }`}
                        >
                          {STATUS_LABELS[account.status] ||
                            account.status}
                        </span>
                      </p>

                      <p className="break-all text-body text-text-soft">
                        {account.email}
                      </p>

                      <p className="text-caption text-text-muted">
                        Roles:{' '}
                        {account.roles.length > 0
                          ? account.roles.join(', ')
                          : 'None assigned'}
                      </p>

                      {rolesAvailable && !isSelf && (
                        <div className="mt-2 space-y-2">
                          {assignments
                            .filter(
                              (assignment) =>
                                assignment.admin_user_id ===
                                  account.id &&
                                assignment.revoked_at === null &&
                                assignment.scope_type === 'platform',
                            )
                            .map((assignment) => {
                              const matchedRole = roles.find(
                                (item) =>
                                  item.id === assignment.role_id,
                              );
                              const roleLabel =
                                matchedRole?.key ||
                                assignment.role_id;

                              return (
                                <div
                                  key={assignment.id}
                                  className="inline-flex items-center gap-2 mr-2 border-brut-thin border-ink bg-surface-tint px-2 py-1 text-caption font-bold"
                                >
                                  <span>{roleLabel}</span>
                                  <button
                                    type="button"
                                    disabled={actionKey !== ''}
                                    onClick={() =>
                                      void revokeRoleAssignment(
                                        account,
                                        assignment,
                                        roleLabel,
                                      )
                                    }
                                    className="underline hover:text-danger disabled:opacity-50"
                                  >
                                    Revoke
                                  </button>
                                </div>
                              );
                            })}

                          {account.status === 'active' &&
                            roles.length > 0 && (
                              <div className="flex flex-wrap items-end gap-2 pt-1">
                                <div className="w-56">
                                  <BaggSelect
                                    label="Assign role"
                                    value={
                                      grantRolesByAccount[
                                        account.id
                                      ] || roles[0].key
                                    }
                                    options={roles.map((role) => ({
                                      value: role.key,
                                      label: role.name || role.key,
                                    }))}
                                    onChange={(value) =>
                                      setGrantRolesByAccount(
                                        (prev) => ({
                                          ...prev,
                                          [account.id]: value,
                                        }),
                                      )
                                    }
                                    disabled={actionKey !== ''}
                                  />
                                </div>

                                <Button
                                  type="button"
                                  size="md"
                                  variant="outline"
                                  loading={actionFor('role-grant')}
                                  disabled={actionKey !== ''}
                                  onClick={() =>
                                    void grantRole(account)
                                  }
                                >
                                  Assign role
                                </Button>
                              </div>
                            )}
                        </div>
                      )}

                      <p className="text-caption text-text-muted">
                        Invited {formatTimestamp(account.invited_at)}
                        {account.activated_at
                          ? ` · Activated ${formatTimestamp(account.activated_at)}`
                          : ''}
                        {account.suspended_at
                          ? ` · Suspended ${formatTimestamp(account.suspended_at)}`
                          : ''}
                        {account.disabled_at
                          ? ` · Disabled ${formatTimestamp(account.disabled_at)}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 space-y-2">
                    <button
                      type="button"
                      className="text-caption font-bold underline disabled:opacity-50"
                      aria-expanded={Boolean(
                        accessByAccount[account.id],
                      )}
                      disabled={accessLoading === account.id}
                      onClick={() => void toggleAccess(account)}
                    >
                      {accessLoading === account.id
                        ? 'Loading effective access…'
                        : accessByAccount[account.id]
                          ? 'Hide effective access'
                          : 'View effective access'}
                    </button>

                    {accessByAccount[account.id] && (
                      <div className="space-y-2 border-brut-thin border-ink bg-surface-tint p-3 text-caption">
                        <p>
                          <span className="font-bold">
                            Platform roles:
                          </span>{' '}
                          {accessByAccount[account.id].platform.roles
                            .length > 0
                            ? accessByAccount[
                                account.id
                              ].platform.roles.join(', ')
                            : 'None'}
                        </p>
                        <p>
                          <span className="font-bold">
                            Platform permissions:
                          </span>{' '}
                          {accessByAccount[account.id].platform
                            .permissions.length > 0
                            ? accessByAccount[
                                account.id
                              ].platform.permissions.join(', ')
                            : 'None'}
                        </p>
                        <p>
                          <span className="font-bold">
                            Workspace grants:
                          </span>{' '}
                          {accessByAccount[account.id].workspaces
                            .length > 0
                            ? accessByAccount[
                                account.id
                              ].workspaces
                                .map(
                                  (grant) =>
                                    `${grant.workspace_id} (${grant.roles.join(', ')})`,
                                )
                                .join('; ')
                            : 'None'}
                        </p>
                      </div>
                    )}
                  </div>

                  {!isSelf && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {(account.status === 'invited' ||
                        account.status === 'pending_activation') && (
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={actionFor('invitation/resend')}
                          disabled={actionKey !== ''}
                          onClick={() =>
                            void runAction(
                              account,
                              'invitation/resend',
                              'Activation link re-issued',
                            )
                          }
                        >
                          Resend activation
                        </Button>
                      )}

                      {account.status === 'active' && (
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={actionFor('password-reset')}
                          disabled={actionKey !== ''}
                          onClick={() =>
                            void runAction(
                              account,
                              'password-reset',
                              'Password reset sent',
                            )
                          }
                        >
                          Send password reset
                        </Button>
                      )}

                      {(account.status === 'active' ||
                        account.status === 'suspended') && (
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={actionFor('unlock')}
                          disabled={actionKey !== ''}
                          onClick={() =>
                            void runAction(
                              account,
                              'unlock',
                              'Password lock cleared',
                            )
                          }
                        >
                          Unlock
                        </Button>
                      )}

                      {account.status === 'active' && (
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={actionFor('suspend')}
                          disabled={actionKey !== ''}
                          onClick={() =>
                            void runAction(
                              account,
                              'suspend',
                              'Staff access suspended',
                              {
                                confirmText: `Suspend ${account.email}? Their sessions will end immediately.`,
                              },
                            )
                          }
                        >
                          <UserX
                            className="h-4 w-4"
                            aria-hidden="true"
                          />
                          Suspend
                        </Button>
                      )}

                      {account.status === 'suspended' && (
                        <Button
                          type="button"
                          size="md"
                          variant="outline"
                          loading={actionFor('reactivate')}
                          disabled={actionKey !== ''}
                          onClick={() =>
                            void runAction(
                              account,
                              'reactivate',
                              'Staff access reactivated',
                            )
                          }
                        >
                          <UserCheck
                            className="h-4 w-4"
                            aria-hidden="true"
                          />
                          Reactivate
                        </Button>
                      )}

                      {account.status !== 'disabled' && (
                        <>
                          <Button
                            type="button"
                            size="md"
                            variant="outline"
                            loading={actionFor('reset')}
                            disabled={actionKey !== ''}
                            onClick={() =>
                              void runAction(
                                account,
                                'reset',
                                'Credentials cleared',
                                {
                                  confirmText: `Clear every credential for ${account.email} and send a fresh activation link?`,
                                },
                              )
                            }
                          >
                            <ShieldAlert
                              className="h-4 w-4"
                              aria-hidden="true"
                            />
                            Reset credentials
                          </Button>

                          <Button
                            type="button"
                            size="md"
                            variant="danger"
                            loading={actionFor('disable')}
                            disabled={actionKey !== ''}
                            onClick={() =>
                              void runAction(
                                account,
                                'disable',
                                'Staff access disabled',
                                {
                                  confirmText: `Disable ${account.email} permanently? Disabled staff accounts cannot be reactivated or reset.`,
                                },
                              )
                            }
                          >
                            Disable
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {stepUp.dialog}
    </PageContainer>
  );
}
