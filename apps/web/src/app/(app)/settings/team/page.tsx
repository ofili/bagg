
'use client';


import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Loader2,
  Mail,
  RefreshCw,
  Shield,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';

const API_BASE = '/api';

type TeamRole = 'owner' | 'admin' | 'member';
type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

type TeamMember = {
  id: string | null;
  user_id: string;
  email: string;
  full_name: string | null;
  role: TeamRole;
  joined_at: string | null;
  is_owner: boolean;
};

type TeamInvitation = {
  id: string;
  email: string;
  role: 'admin' | 'member';
  status: InvitationStatus;
  expires_at: string;
  created_at: string;
};

type TeamSeatState = {
  enabled: boolean;
  limit: number;
  active: number;
  pending: number;
  available: number;
  total_used: number;
};

type TeamOverview = {
  workspace_id: string;
  seats: TeamSeatState;
  members: TeamMember[];
  invitations: TeamInvitation[];
};

type AuthMe = {
  user?: {
    id: string;
    email?: string;
    full_name?: string | null;
  };
};

type ApiError = {
  detail?: string;
  message?: string;
};

async function readJson<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

async function getError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as ApiError | null;
  return body?.detail || body?.message || `Request failed (${response.status}).`;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';

  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function initials(member: TeamMember): string {
  const source = member.full_name?.trim() || member.email;
  return source.slice(0, 1).toUpperCase();
}

function roleLabel(role: TeamRole): string {
  return role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Member';
}

function statusLabel(status: InvitationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export default function TeamSettingsPage() {
  const [team, setTeam] = useState<TeamOverview | null>(null);
  const [auth, setAuth] = useState<AuthMe | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    setError(null);

    try {
      const [teamResponse, authResponse] = await Promise.all([
        fetch(`${API_BASE}/team`, {
          credentials: 'include',
          cache: 'no-store',
        }),
        fetch(`${API_BASE}/auth/me`, {
          credentials: 'include',
          cache: 'no-store',
        }),
      ]);

      if (teamResponse.status === 401 || authResponse.status === 401) {
        window.location.assign(
          `/login?next=${encodeURIComponent('/settings/team')}`,
        );
        return;
      }

      if (!teamResponse.ok) throw new Error(await getError(teamResponse));
      if (!authResponse.ok) throw new Error(await getError(authResponse));

      const [teamData, authData] = await Promise.all([
        readJson<TeamOverview>(teamResponse),
        readJson<AuthMe>(authResponse),
      ]);

      setTeam(teamData);
      setAuth(authData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load team settings.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const actor = useMemo(() => {
    const userId = auth?.user?.id;
    if (!userId || !team) return null;
    return team.members.find((member) => member.user_id === userId) ?? null;
  }, [auth?.user?.id, team]);

  const isOwner = actor?.is_owner === true;
  const isAdmin = actor?.role === 'admin';
  const canManageTeam = isOwner || isAdmin;

  const canInvite = Boolean(
    team?.seats.enabled &&
    team.seats.available > 0 &&
    canManageTeam,
  );

  const canInviteAsAdmin = isOwner;

  async function mutate(
    path: string,
    method: 'POST' | 'DELETE' | 'PATCH',
    body?: Record<string, unknown>,
    successMessage?: string,
  ) {
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch(`${API_BASE}${path}`, {
        method,
        credentials: 'include',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) throw new Error(await getError(response));

      if (successMessage) setNotice(successMessage);
      await load(true);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The operation could not be completed.');
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  async function handleInvite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;

    const accepted = await mutate(
      '/team/invitations',
      'POST',
      { email, role: inviteRole },
      `Invitation sent to ${email}.`,
    );

    if (accepted) {
      setInviteEmail('');
      setInviteRole('member');
    }
  }

  async function handleRevoke(invitation: TeamInvitation) {
    if (!window.confirm(`Revoke the invitation sent to ${invitation.email}?`)) return;

    await mutate(
      `/team/invitations/${encodeURIComponent(invitation.id)}/revoke`,
      'POST',
      undefined,
      `Invitation to ${invitation.email} revoked.`,
    );
  }

  async function handleRemove(member: TeamMember) {
    if (!member.id) return;

    const name = member.full_name || member.email;
    if (!window.confirm(`Remove ${name} from this workspace?`)) return;

    await mutate(
      `/team/members/${encodeURIComponent(member.id)}`,
      'DELETE',
      undefined,
      `${name} was removed from the team.`,
    );
  }

  async function handleRoleChange(
    member: TeamMember,
    role: 'admin' | 'member',
  ) {
    if (!member.id || !isOwner) return;

    await mutate(
      `/team/members/${encodeURIComponent(member.id)}/role`,
      'PATCH',
      { role },
      `${member.email} is now ${role}.`,
    );
  }

  const activeInvitations = team?.invitations.filter(
    (invitation) => invitation.status === 'pending',
  ) ?? [];

  if (loading) {
    return (
      <main className="mx-auto max-w-5xl px-5 py-10">
        <div className="flex min-h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-text-muted" aria-label="Loading team" />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl space-y-7 px-5 py-8 sm:py-10">
      <div>
        <Link
          href="/settings"
          className="inline-flex min-h-10 items-center gap-2 text-caption font-bold text-text-soft hover:text-text"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Workspace settings
        </Link>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-caption font-extrabold uppercase tracking-wide text-text-muted">
              <Users className="h-4 w-4" aria-hidden="true" />
              Workspace
            </div>
            <h1 className="mt-2 text-title text-text">Team</h1>
            <p className="mt-2 max-w-2xl text-body text-text-soft">
              Invite people to help manage this workspace. Owners and admins can
              manage team access according to their permissions.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void load(true)}
            disabled={refreshing || submitting}
            className="inline-flex min-h-11 items-center justify-center gap-2 border-brut-thin border-ink bg-surface px-4 text-caption font-extrabold text-text shadow-brut-sm disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="border-brut-thin border-ink bg-peach p-4 text-body text-ink">
          <p className="font-extrabold">Something needs attention</p>
          <p className="mt-1">{error}</p>
        </div>
      )}

      {notice && (
        <div role="status" className="border-brut-thin border-ink bg-sun p-4 text-body text-ink">
          {notice}
        </div>
      )}

      {!team ? (
        <div className="border-brut-thin border-ink bg-surface p-5">
          <p className="font-bold text-text">Team information is unavailable.</p>
          <button
            type="button"
            onClick={() => void load(true)}
            className="mt-3 min-h-10 border-brut-thin border-ink bg-mango px-4 text-caption font-extrabold text-ink"
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-3">
            <div className="border-brut-thin border-ink bg-surface p-4 shadow-brut-sm">
              <p className="text-caption font-bold text-text-muted">Additional seats used</p>
              <p className="mt-2 text-title text-text tabular-nums">
                {team.seats.active} <span className="text-body text-text-muted">/ {team.seats.limit}</span>
              </p>
              <p className="mt-1 text-caption text-text-soft">Active team members</p>
            </div>

            <div className="border-brut-thin border-ink bg-surface p-4 shadow-brut-sm">
              <p className="text-caption font-bold text-text-muted">Pending invitations</p>
              <p className="mt-2 text-title text-text tabular-nums">{team.seats.pending}</p>
              <p className="mt-1 text-caption text-text-soft">These reserve seats</p>
            </div>

            <div className="border-brut-thin border-ink bg-mango p-4 shadow-brut-sm">
              <p className="text-caption font-bold text-ink">Available seats</p>
              <p className="mt-2 text-title text-ink tabular-nums">{team.seats.available}</p>
              <p className="mt-1 text-caption text-ink">For additional members</p>
            </div>
          </section>

          {!team.seats.enabled && (
            <section className="border-brut-thin border-ink bg-sun p-5 shadow-brut-sm">
              <h2 className="text-heading text-ink">Team access is part of Professional</h2>
              <p className="mt-2 max-w-2xl text-body text-ink">
                Upgrade this workspace to Professional to invite up to three
                additional members. Existing team access is preserved if a
                subscription changes; new invitations and acceptances are blocked
                while the entitlement is inactive.
              </p>
              <Link
                href="/settings#plan"
                className="mt-4 inline-flex min-h-11 items-center justify-center border-brut-thin border-ink bg-ink px-4 text-caption font-extrabold text-white shadow-brut-sm"
              >
                View plans
              </Link>
            </section>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-heading text-text">People</h2>
                <p className="mt-1 text-caption text-text-muted">
                  Workspace owner and active team members.
                </p>
              </div>
              <span className="border-brut-thin border-ink bg-surface px-3 py-1 text-caption font-extrabold text-text">
                {team.members.length} {team.members.length === 1 ? 'person' : 'people'}
              </span>
            </div>

            <div className="overflow-hidden border-brut-thin border-ink bg-surface">
              {team.members.map((member) => {
                const canRemove =
                  canManageTeam &&
                  !member.is_owner &&
                  Boolean(member.id) &&
                  (isOwner || member.role === 'member');

                const canChangeRole =
                  isOwner &&
                  !member.is_owner &&
                  Boolean(member.id);

                return (
                  <div
                    key={member.user_id}
                    className="flex flex-col gap-3 border-b border-line-subtle p-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center border-brut-thin border-ink bg-sun text-body font-extrabold text-ink">
                        {initials(member)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-extrabold text-text">
                          {member.full_name || member.email}
                          {member.user_id === auth?.user?.id && (
                            <span className="ml-2 text-caption font-semibold text-text-muted">(You)</span>
                          )}
                        </p>
                        <p className="truncate text-caption text-text-muted">{member.email}</p>
                        {member.joined_at && (
                          <p className="mt-1 text-caption text-text-muted">
                            Joined {formatDate(member.joined_at)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      <span className="inline-flex min-h-8 items-center gap-1.5 border-brut-thin border-ink bg-surface-tint px-3 text-caption font-extrabold text-text">
                        {member.role === 'owner' && <Shield className="h-3.5 w-3.5" />}
                        {roleLabel(member.role)}
                      </span>

                      {canChangeRole && (
                        <select
                          aria-label={`Change role for ${member.email}`}
                          value={member.role}
                          disabled={submitting}
                          onChange={(event) => {
                            const role = event.target.value as 'admin' | 'member';
                            void handleRoleChange(member, role);
                          }}
                          className="min-h-10 border-brut-thin border-ink bg-surface px-2 text-caption font-bold text-text"
                        >
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                        </select>
                      )}

                      {canRemove && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleRemove(member)}
                          className="inline-flex min-h-10 items-center gap-2 border-brut-thin border-ink bg-surface px-3 text-caption font-bold text-status-late-fg hover:bg-peach disabled:opacity-60"
                        >
                          <UserMinus className="h-4 w-4" />
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {!actor && (
              <p className="text-caption text-text-muted">
                Your account is not listed as a member of this workspace. Team
                actions are therefore unavailable.
              </p>
            )}
          </section>

          <section className="space-y-3">
            <div>
              <h2 className="text-heading text-text">Invite someone</h2>
              <p className="mt-1 text-caption text-text-muted">
                Invitations are sent by email and expire according to the workspace invitation policy.
              </p>
            </div>

            <div className="border-brut-thin border-ink bg-surface p-4 sm:p-5">
              {canInvite ? (
                <form onSubmit={handleInvite} className="grid gap-3 sm:grid-cols-[1fr_180px_auto] sm:items-end">
                  <label className="block">
                    <span className="mb-1.5 block text-caption font-extrabold text-text">Email address</span>
                    <input
                      type="email"
                      required
                      maxLength={320}
                      autoComplete="email"
                      placeholder="teammate@example.com"
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      disabled={submitting}
                      className="min-h-11 w-full border-brut-thin border-ink bg-surface px-3 text-body text-text outline-none focus:ring-2 focus:ring-ink"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-caption font-extrabold text-text">Role</span>
                    <select
                      value={inviteRole}
                      onChange={(event) => setInviteRole(event.target.value as 'member' | 'admin')}
                      disabled={submitting}
                      className="min-h-11 w-full border-brut-thin border-ink bg-surface px-3 text-body text-text"
                    >
                      <option value="member">Member</option>
                      {canInviteAsAdmin && <option value="admin">Admin</option>}
                    </select>
                  </label>

                  <button
                    type="submit"
                    disabled={submitting || !inviteEmail.trim()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 border-brut-thin border-ink bg-mango px-5 text-caption font-extrabold text-ink shadow-brut-sm disabled:opacity-60"
                  >
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                    Send invite
                  </button>
                </form>
              ) : (
                <div className="flex items-start gap-3">
                  <Mail className="mt-0.5 h-5 w-5 shrink-0 text-text-muted" />
                  <div>
                    <p className="font-extrabold text-text">
                      {!canManageTeam
                        ? 'Only the owner or a team admin can invite people.'
                        : !team.seats.enabled
                          ? 'Upgrade to Professional to invite team members.'
                          : 'No additional seats are available.'}
                    </p>
                    <p className="mt-1 text-caption text-text-soft">
                      Active members and pending invitations both count toward the
                      additional-seat limit.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <div>
              <h2 className="text-heading text-text">Pending invitations</h2>
              <p className="mt-1 text-caption text-text-muted">
                Revoke an invitation if the recipient should no longer have access.
              </p>
            </div>

            <div className="overflow-hidden border-brut-thin border-ink bg-surface">
              {activeInvitations.length === 0 ? (
                <p className="p-4 text-body text-text-muted">There are no pending invitations.</p>
              ) : (
                activeInvitations.map((invitation) => (
                  <div
                    key={invitation.id}
                    className="flex flex-col gap-3 border-b border-line-subtle p-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-extrabold text-text">{invitation.email}</p>
                      <p className="mt-1 text-caption text-text-muted">
                        {roleLabel(invitation.role)} · Sent {formatDate(invitation.created_at)} ·
                        Expires {formatDate(invitation.expires_at)}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="border-brut-thin border-ink bg-sun px-3 py-1 text-caption font-extrabold text-ink">
                        {statusLabel(invitation.status)}
                      </span>
                      {canManageTeam && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleRevoke(invitation)}
                          className="min-h-10 border-brut-thin border-ink bg-surface px-3 text-caption font-bold text-status-late-fg hover:bg-peach disabled:opacity-60"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <p className="border-t border-line-subtle pt-4 text-caption text-text-muted">
            Owners retain full control of the workspace. Admins can manage ordinary
            members and invitations, but only the owner can appoint or remove admins.
            Access changes are enforced by Bagg on the server.
          </p>
        </>
      )}
    </main>
  );
}
