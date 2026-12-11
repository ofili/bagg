import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneWorkspaceDetail } from '@/components/control-plane/ControlPlaneWorkspaceDetail';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { completeStepUp, stepUpRoutes } from '../helpers/step-up';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

const workspace = {
  id: 'ws-1',
  name: 'Acme Workspace',
  business_name: 'Acme Ltd',
  country: 'GB',
  timezone: 'Europe/London',
  default_currency: 'GBP',
  tier: 'pro',
  onboarding_completed: true,
  created_at: '2026-01-01T09:00:00Z',
  owner: {
    id: 'user-1',
    email: 'owner@acme.example',
    full_name: 'Acme Owner',
    is_active: true,
  },
  subscription: {
    plan: 'pro',
    subscription_status: 'active',
    access_source: 'subscription',
    is_paid: true,
    in_grace_period: false,
    current_period_end: '2027-01-01T00:00:00Z',
  },
  entitlements: {
    'invoices.recurring.enabled': true,
    'documents.send.monthly_limit': 100,
  },
  available_entitlement_keys: [],
  usage: {
    period_start: '2026-12-01T00:00:00Z',
    metrics: {},
  },
};

function workspaceRoutes() {
  return [
    {
      match: 'GET /api/control/v1/me',
      respond: () => ({
        staff: { id: 'staff-ops' },
        access: {
          permissions: ['workspaces.read', 'workspaces.manage'],
        },
      }),
    },
    {
      match: 'GET /api/control/v1/workspaces/ws-1/billing',
      respond: () => ({
        credit_balance: 0,
        credit_ledger: [],
        checkouts: [],
      }),
    },
    {
      match: 'GET /api/control/v1/workspaces/ws-1/entitlement-overrides',
      respond: () => [],
    },
    {
      match: 'GET /api/control/v1/workspaces/ws-1',
      respond: () => workspace,
    },
  ];
}

beforeEach(() => {
  resetNavigation('/control/workspaces/ws-1');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ControlPlaneWorkspaceDetail', () => {
  it('transfers ownership and resets onboarding with audited reasons', async () => {
    const fetchMock = mockFetch([
      ...workspaceRoutes(),
      {
        match:
          'POST /api/control/v1/workspaces/ws-1/transfer-ownership',
        respond: () => ({
          workspace_id: 'ws-1',
          previous_owner_id: 'user-1',
          new_owner_id: 'user-2',
        }),
      },
      {
        match:
          'POST /api/control/v1/workspaces/ws-1/onboarding/reset',
        respond: () => ({
          workspace_id: 'ws-1',
          onboarding_completed: false,
          progress_reset: true,
        }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneWorkspaceDetail workspaceId="ws-1" />);

    expect(await screen.findByText('Acme Ltd')).toBeInTheDocument();
    expect(
      await screen.findByText('Workspace actions', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    await screen.findByLabelText(
      /New owner email/,
      {},
      { timeout: 5000 },
    );

    fireEvent.change(screen.getByLabelText(/New owner email/), {
      target: { value: 'new-owner@acme.example' },
    });
    fireEvent.change(screen.getAllByLabelText(/^Reason/)[0], {
      target: { value: 'Customer requested an ownership change.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Transfer ownership' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText(
        /Ownership transferred to new-owner@acme\.example/,
      ),
    ).toBeInTheDocument();
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining(
        'Transfer ownership of Acme Ltd to new-owner@acme.example',
      ),
    );

    const transferCall = fetchMock.calls.find(
      (call) =>
        call.url ===
        '/api/control/v1/workspaces/ws-1/transfer-ownership',
    );
    expect(JSON.parse(String(transferCall?.init?.body))).toEqual({
      target_email: 'new-owner@acme.example',
      reason: 'Customer requested an ownership change.',
    });
    expect(
      new Headers(transferCall?.init?.headers).get(
        'X-Admin-Step-Up-Proof',
      ),
    ).toBeTruthy();

    fireEvent.change(screen.getAllByLabelText(/^Reason/)[1], {
      target: { value: 'Support restarted onboarding after import.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Reset onboarding' }),
    );

    expect(
      await screen.findByText(
        'Workspace onboarding reset. Progress was cleared.',
      ),
    ).toBeInTheDocument();

    const resetCall = fetchMock.calls.find(
      (call) =>
        call.url ===
        '/api/control/v1/workspaces/ws-1/onboarding/reset',
    );
    expect(JSON.parse(String(resetCall?.init?.body))).toEqual({
      reason: 'Support restarted onboarding after import.',
    });
  });

  it('sends an idempotency key with credit adjustments', async () => {
    const fetchMock = mockFetch([
      ...workspaceRoutes(),
      {
        match: 'POST /api/control/v1/workspaces/ws-1/credits/adjust',
        respond: () => ({
          entry_id: 'ledger-1',
          delta: 25,
          balance_after: 25,
        }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneWorkspaceDetail workspaceId="ws-1" />);

    await screen.findByText('Acme Ltd');
    await screen.findByLabelText(/Credit delta/, {}, { timeout: 5000 });

    fireEvent.change(screen.getByLabelText(/Credit delta/), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText(/Adjustment reason/), {
      target: { value: 'Goodwill credit for a support incident.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Adjust credits' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText(/Adjusted credits by \+25/),
    ).toBeInTheDocument();

    const creditCall = fetchMock.calls.find(
      (call) =>
        call.url ===
        '/api/control/v1/workspaces/ws-1/credits/adjust',
    );
    const headers = new Headers(creditCall?.init?.headers);

    expect(headers.get('Idempotency-Key')).toBeTruthy();
    expect(JSON.parse(String(creditCall?.init?.body))).toEqual({
      delta: 25,
      reason: 'Goodwill credit for a support incident.',
    });
  });

  it('reuses the idempotency key when a credit adjustment is retried', async () => {
    let attempt = 0;
    const fetchMock = mockFetch([
      ...workspaceRoutes(),
      {
        match: 'POST /api/control/v1/workspaces/ws-1/credits/adjust',
        respond: () => {
          attempt += 1;

          if (attempt === 1) {
            return json(
              { detail: 'Credit ledger temporarily unavailable.' },
              503,
            );
          }

          return {
            entry_id: 'ledger-1',
            delta: 25,
            balance_after: 25,
          };
        },
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneWorkspaceDetail workspaceId="ws-1" />);

    await screen.findByText('Acme Ltd');
    await screen.findByLabelText(/Credit delta/, {}, { timeout: 5000 });

    fireEvent.change(screen.getByLabelText(/Credit delta/), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText(/Adjustment reason/), {
      target: { value: 'Goodwill credit for a support incident.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Adjust credits' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText('Credit ledger temporarily unavailable.'),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Adjust credits' }),
    );

    await completeStepUp();

    expect(
      await screen.findByText(/Adjusted credits by \+25/),
    ).toBeInTheDocument();

    const creditCalls = fetchMock.calls.filter(
      (call) =>
        call.url ===
        '/api/control/v1/workspaces/ws-1/credits/adjust',
    );
    const keys = creditCalls.map((call) =>
      new Headers(call.init?.headers).get('Idempotency-Key'),
    );

    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('hides workspace actions without workspaces.manage', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/me',
        respond: () => ({
          staff: { id: 'staff-analyst' },
          access: { permissions: ['workspaces.read'] },
        }),
      },
      {
        match: 'GET /api/control/v1/workspaces/ws-1/billing',
        respond: () => ({
          credit_balance: 0,
          credit_ledger: [],
          checkouts: [],
        }),
      },
      {
        match: 'GET /api/control/v1/workspaces/ws-1/entitlement-overrides',
        respond: () => [],
      },
      {
        match: 'GET /api/control/v1/workspaces/ws-1',
        respond: () => workspace,
      },
    ]);

    render(<ControlPlaneWorkspaceDetail workspaceId="ws-1" />);

    await screen.findByText('Acme Ltd');

    expect(
      screen.queryByText('Workspace actions'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Transfer ownership' }),
    ).not.toBeInTheDocument();
  });
});
