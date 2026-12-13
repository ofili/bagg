import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TeamSettingsPage from '@/app/(app)/settings/team/page';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';

type Role = 'owner' | 'admin' | 'member';

type Member = {
  id: string | null;
  user_id: string;
  email: string;
  full_name: string | null;
  role: Role;
  joined_at: string | null;
  is_owner: boolean;
};

type Invitation = {
  id: string;
  email: string;
  role: 'admin' | 'member';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  created_at: string;
  expires_at: string;
};

const OWNER_ID = 'user-owner';
const ADMIN_ID = 'user-admin';
const MEMBER_ID = 'user-member';

const owner: Member = {
  id: null,
  user_id: OWNER_ID,
  email: 'owner@example.com',
  full_name: 'Workspace Owner',
  role: 'owner',
  joined_at: '2026-11-01T10:00:00Z',
  is_owner: true,
};

const admin: Member = {
  id: 'membership-admin',
  user_id: ADMIN_ID,
  email: 'admin@example.com',
  full_name: 'Team Admin',
  role: 'admin',
  joined_at: '2026-11-02T10:00:00Z',
  is_owner: false,
};

const member: Member = {
  id: 'membership-member',
  user_id: MEMBER_ID,
  email: 'member@example.com',
  full_name: 'Team Member',
  role: 'member',
  joined_at: '2026-11-03T10:00:00Z',
  is_owner: false,
};

const invitation: Invitation = {
  id: 'invitation-123',
  email: 'pending@example.com',
  role: 'member',
  status: 'pending',
  created_at: '2026-12-01T10:00:00Z',
  expires_at: '2026-12-08T10:00:00Z',
};

function teamResponse({
  enabled = true,
  available = 1,
  members = [owner, admin, member],
  invitations = [invitation],
}: {
  enabled?: boolean;
  available?: number;
  members?: Member[];
  invitations?: Invitation[];
} = {}) {
  const active = members.filter((item) => !item.is_owner).length;
  const pending = invitations.filter(
    (item) => item.status === 'pending',
  ).length;

  return {
    workspace_id: 'workspace-123',
    seats: {
      enabled,
      limit: 3,
      active,
      pending,
      available,
      total_used: active + pending,
    },
    members,
    invitations,
  };
}

function authResponse(userId = OWNER_ID) {
  return {
    user: {
      id: userId,
      email: 'owner@example.com',
      full_name: 'Workspace Owner',
    },
  };
}

function routes({
  userId = OWNER_ID,
  team = teamResponse(),
  extra = [],
}: {
  userId?: string;
  team?: ReturnType<typeof teamResponse>;
  extra?: FetchRoute[];
} = {}): FetchRoute[] {
  return [
    {
      match: 'GET /api/team',
      respond: () => team,
    },
    {
      match: 'GET /api/auth/me',
      respond: () => authResponse(userId),
    },
    ...extra,
  ];
}

function setup(options: Parameters<typeof routes>[0] = {}) {
  const fetchMock = mockFetch(routes(options));
  render(<TeamSettingsPage />);
  return fetchMock;
}

function calls(
  fetchMock: ReturnType<typeof mockFetch>,
  method: string,
  url: string,
) {
  return fetchMock.calls.filter(
    (call) => call.method === method && call.url === url,
  );
}

function requestBody(
  fetchMock: ReturnType<typeof mockFetch>,
  method: string,
  url: string,
) {
  const call = calls(fetchMock, method, url)[0];
  return call?.init?.body
    ? JSON.parse(String(call.init.body))
    : undefined;
}

describe('Team settings: overview', () => {
  beforeEach(() => {
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads the team and displays members, invitations and seat usage', async () => {
    const fetchMock = setup();

    expect(
      await screen.findByRole('heading', { name: 'Team' }),
    ).toBeInTheDocument();

    expect(screen.getByText('Additional seats used')).toBeInTheDocument();
    // The seat card and the section below both use this label.
    expect(
      screen.getByText('Pending invitations', { selector: 'p' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Pending invitations' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Available seats')).toBeInTheDocument();

    expect(screen.getByText('Workspace Owner')).toBeInTheDocument();
    expect(screen.getByText('Team Admin')).toBeInTheDocument();
    expect(screen.getByText('Team Member')).toBeInTheDocument();
    expect(screen.getByText('pending@example.com')).toBeInTheDocument();

    expect(calls(fetchMock, 'GET', '/api/team')).toHaveLength(1);
    expect(calls(fetchMock, 'GET', '/api/auth/me')).toHaveLength(1);
  });

  it('shows the Professional entitlement state when team access is disabled', async () => {
    setup({
      team: teamResponse({ enabled: false, available: 0 }),
    });

    expect(
      await screen.findByRole('heading', {
        name: 'Team access is part of Professional',
      }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('link', { name: 'View plans' }),
    ).toHaveAttribute('href', '/settings#plan');

    expect(
      screen.getByText('Upgrade to Professional to invite team members.'),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Send invite' }),
    ).not.toBeInTheDocument();
  });

  it('blocks invitations when no additional seats are available', async () => {
    setup({
      team: teamResponse({ available: 0 }),
    });

    await screen.findByRole('heading', { name: 'Team' });

    expect(
      screen.getByText('No additional seats are available.'),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Send invite' }),
    ).not.toBeInTheDocument();
  });

  it('does not expose management actions to an ordinary member', async () => {
    setup({ userId: MEMBER_ID });

    await screen.findByRole('heading', { name: 'Team' });

    expect(
      screen.getByText(
        'Only the owner or a team admin can invite people.',
      ),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Send invite' }),
    ).not.toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Remove' }),
    ).not.toBeInTheDocument();

    expect(
      screen.queryByLabelText('Change role for admin@example.com'),
    ).not.toBeInTheDocument();
  });

  it('does not expose management actions to a user absent from the team', async () => {
    setup({ userId: 'unknown-user' });

    await screen.findByRole('heading', { name: 'Team' });

    expect(
      screen.getByText(/Your account is not listed as a member/),
    ).toBeInTheDocument();

    expect(
      screen.getByText(
        'Only the owner or a team admin can invite people.',
      ),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Send invite' }),
    ).not.toBeInTheDocument();
  });
});

describe('Team settings: invitations', () => {
  beforeEach(() => {
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('allows the owner to invite an admin', async () => {
    const fetchMock = setup({
      extra: [
        {
          match: 'POST /api/team/invitations',
          respond: () => ({ id: 'new-invitation' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.change(screen.getByPlaceholderText('teammate@example.com'), {
      target: { value: '  NEW.ADMIN@example.com  ' },
    });

    fireEvent.change(screen.getByLabelText('Role'), {
      target: { value: 'admin' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    await waitFor(() => {
      expect(
        calls(fetchMock, 'POST', '/api/team/invitations'),
      ).toHaveLength(1);
    });

    expect(
      requestBody(fetchMock, 'POST', '/api/team/invitations'),
    ).toEqual({
      email: 'new.admin@example.com',
      role: 'admin',
    });

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Invitation sent to new.admin@example.com.',
    );
  });

  it('allows an admin to invite a member but not appoint another admin', async () => {
    const fetchMock = setup({
      userId: ADMIN_ID,
      extra: [
        {
          match: 'POST /api/team/invitations',
          respond: () => ({ id: 'new-invitation' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    const roleSelect = screen.getByLabelText('Role');

    expect(roleSelect).toHaveValue('member');
    expect(
      screen.queryByRole('option', { name: 'Admin' }),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('teammate@example.com'), {
      target: { value: 'new.member@example.com' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    await waitFor(() => {
      expect(
        calls(fetchMock, 'POST', '/api/team/invitations'),
      ).toHaveLength(1);
    });

    expect(
      requestBody(fetchMock, 'POST', '/api/team/invitations'),
    ).toEqual({
      email: 'new.member@example.com',
      role: 'member',
    });
  });

  it('revokes a pending invitation after confirmation', async () => {
    const fetchMock = setup({
      extra: [
        {
          match: 'POST /api/team/invitations/invitation-123/revoke',
          respond: () => ({ message: 'revoked' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() => {
      expect(
        calls(
          fetchMock,
          'POST',
          '/api/team/invitations/invitation-123/revoke',
        ),
      ).toHaveLength(1);
    });

    expect(window.confirm).toHaveBeenCalledWith(
      'Revoke the invitation sent to pending@example.com?',
    );
  });

  it('does not revoke an invitation when confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));

    const fetchMock = setup();

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    expect(
      calls(
        fetchMock,
        'POST',
        '/api/team/invitations/invitation-123/revoke',
      ),
    ).toHaveLength(0);
  });
});

describe('Team settings: membership management', () => {
  beforeEach(() => {
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('allows the owner to promote a member to admin', async () => {
    const fetchMock = setup({
      extra: [
        {
          match: 'PATCH /api/team/members/membership-member/role',
          respond: () => ({ role: 'admin' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.change(
      screen.getByLabelText('Change role for member@example.com'),
      { target: { value: 'admin' } },
    );

    await waitFor(() => {
      expect(
        calls(
          fetchMock,
          'PATCH',
          '/api/team/members/membership-member/role',
        ),
      ).toHaveLength(1);
    });

    expect(
      requestBody(
        fetchMock,
        'PATCH',
        '/api/team/members/membership-member/role',
      ),
    ).toEqual({ role: 'admin' });
  });

  it('allows the owner to remove an admin', async () => {
    const fetchMock = setup({
      extra: [
        {
          match: 'DELETE /api/team/members/membership-admin',
          respond: () => ({ message: 'removed' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Remove' })[0],
    );

    await waitFor(() => {
      expect(
        calls(
          fetchMock,
          'DELETE',
          '/api/team/members/membership-admin',
        ),
      ).toHaveLength(1);
    });

    expect(window.confirm).toHaveBeenCalledWith(
      'Remove Team Admin from this workspace?',
    );
  });

  it('allows an admin to remove an ordinary member', async () => {
    const fetchMock = setup({
      userId: ADMIN_ID,
      extra: [
        {
          match: 'DELETE /api/team/members/membership-member',
          respond: () => ({ message: 'removed' }),
        },
      ],
    });

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    await waitFor(() => {
      expect(
        calls(
          fetchMock,
          'DELETE',
          '/api/team/members/membership-member',
        ),
      ).toHaveLength(1);
    });
  });

  it('does not allow an admin to remove another admin', async () => {
    const fetchMock = setup({ userId: ADMIN_ID });

    await screen.findByRole('heading', { name: 'Team' });

    // Scope by email: the admin's own row is labelled "(You)".
    const adminRow = screen
      .getByText('admin@example.com')
      .closest('div.border-b');
    const memberRow = screen
      .getByText('member@example.com')
      .closest('div.border-b');

    expect(adminRow).not.toBeNull();
    expect(memberRow).not.toBeNull();

    expect(
      within(adminRow as HTMLElement).queryByRole('button', {
        name: 'Remove',
      }),
    ).not.toBeInTheDocument();

    expect(
      within(memberRow as HTMLElement).getByRole('button', {
        name: 'Remove',
      }),
    ).toBeInTheDocument();

    expect(
      calls(
        fetchMock,
        'DELETE',
        '/api/team/members/membership-admin',
      ),
    ).toHaveLength(0);
  });

  it('does not remove a member when confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));

    const fetchMock = setup();

    await screen.findByRole('heading', { name: 'Team' });

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Remove' })[0],
    );

    expect(
      calls(
        fetchMock,
        'DELETE',
        '/api/team/members/membership-admin',
      ),
    ).toHaveLength(0);
  });
});

describe('Team settings: API and session handling', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the API error when team loading fails', async () => {
    mockFetch([
      {
        match: 'GET /api/team',
        respond: () => json(
          { detail: 'Team access could not be loaded.' },
          503,
        ),
      },
      {
        match: 'GET /api/auth/me',
        respond: () => authResponse(),
      },
    ]);

    render(<TeamSettingsPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Team access could not be loaded.',
    );
  });

  it('redirects to login when the session has expired', async () => {
    const assign = vi.fn();

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { assign },
    });

    mockFetch([
      {
        match: 'GET /api/team',
        respond: () => json({ detail: 'Not authenticated.' }, 401),
      },
      {
        match: 'GET /api/auth/me',
        respond: () => json({ detail: 'Not authenticated.' }, 401),
      },
    ]);

    render(<TeamSettingsPage />);

    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith(
        '/login?next=%2Fsettings%2Fteam',
      );
    });
  });
});