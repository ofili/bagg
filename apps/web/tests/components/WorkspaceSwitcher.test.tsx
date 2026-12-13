import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSwitcher } from '@/components/navigation/WorkspaceSwitcher';

import { mockFetch } from '../helpers/fetch';

vi.mock('@/components/billing', () => ({
  UpgradeModal: ({
    open,
    onClose,
    currentTier,
  }: {
    open: boolean;
    onClose: () => void;
    currentTier: string;
  }) =>
    open ? (
      <div role="dialog" aria-label="Upgrade plans">
        <span>Current tier: {currentTier}</span>
        <button type="button" onClick={onClose}>
          Close plans
        </button>
      </div>
    ) : null,
}));

function mockSubscription(tier: string) {
  return mockFetch([
    {
      match: 'GET /api/billing/subscription',
      respond: () => ({
        tier,
        status: 'active',
        cancel_at_period_end: false,
      }),
    },
  ]);
}

function renderSwitcher(
  tier: string,
  props: {
    businessName?: string;
    variant?: 'default' | 'plain';
  } = {},
) {
  const fetchMock = mockSubscription(tier);

  render(
    <WorkspaceSwitcher
      businessName={props.businessName ?? 'Bagg Studio'}
      variant={props.variant}
    />,
  );

  return fetchMock;
}

async function openSwitcher() {
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Current workspace: Bagg Studio. Click to switch workspace.',
    }),
  );

  return screen.findByRole('menu');
}

describe('WorkspaceSwitcher', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the active workspace and opens its workspace menu', async () => {
    renderSwitcher('professional');

    const menu = await openSwitcher();

    await waitFor(() => {
      expect(within(menu).getByText('Professional')).toBeInTheDocument();
    });

    expect(within(menu).getByText('Current workspace')).toBeInTheDocument();
    // The active workspace appears in the menu header and again in the list.
    expect(within(menu).getAllByText('Bagg Studio')).toHaveLength(2);
    expect(
      within(menu).getByRole('link', { name: /workspace settings/i }),
    ).toHaveAttribute('href', '/settings');
  });

  it('uses the fallback workspace name when the business name is empty', async () => {
    mockSubscription('free');

    render(<WorkspaceSwitcher businessName="   " />);

    const trigger = screen.getByRole('button', {
      name: 'Current workspace: Your business. Click to switch workspace.',
    });

    expect(trigger).toBeInTheDocument();

    fireEvent.click(trigger);

    const menu = await screen.findByRole('menu');

    expect(within(menu).getAllByText('Your business')).toHaveLength(2);
  });

  it('shows the Free plan label and upgrade action for Free accounts', async () => {
    renderSwitcher('free');

    const menu = await openSwitcher();

    expect(within(menu).getByText('Free plan')).toBeInTheDocument();
    expect(
      within(menu).getByRole('button', { name: /upgrade plan/i }),
    ).toBeInTheDocument();
  });

  it('shows the Creator Pro label and Professional upgrade action', async () => {
    renderSwitcher('creator_pro');

    const menu = await openSwitcher();

    await waitFor(() => {
      expect(within(menu).getByText('Creator Pro')).toBeInTheDocument();
    });

    expect(
      within(menu).getByRole('button', {
        name: /upgrade to professional/i,
      }),
    ).toBeInTheDocument();
  });

  it('does not show an upgrade action to Professional accounts', async () => {
    renderSwitcher('professional');

    const menu = await openSwitcher();

    await waitFor(() => {
      expect(within(menu).getByText('Professional')).toBeInTheDocument();
    });

    expect(
      within(menu).queryByRole('button', { name: /upgrade/i }),
    ).not.toBeInTheDocument();
  });

  it('explains the distinction between team access and multiple workspaces', async () => {
    renderSwitcher('professional');

    const menu = await openSwitcher();

    fireEvent.click(
      within(menu).getByRole('button', { name: /add another workspace/i }),
    );

    expect(
      within(menu).getByText('Multiple workspaces'),
    ).toBeInTheDocument();

    expect(
      within(menu).getByText(
        /Professional includes team access for up to three additional members\./,
      ),
    ).toBeInTheDocument();

    expect(
      within(menu).getByText(
        /Studio will add support for multiple workspaces\./,
      ),
    ).toBeInTheDocument();
  });

  it('toggles the multiple-workspaces explanation', async () => {
    renderSwitcher('free');

    const menu = await openSwitcher();
    const addWorkspaceButton = within(menu).getByRole('button', {
      name: /add another workspace/i,
    });

    fireEvent.click(addWorkspaceButton);

    expect(
      within(menu).getByText('Multiple workspaces'),
    ).toBeInTheDocument();

    fireEvent.click(addWorkspaceButton);

    expect(
      within(menu).queryByText('Multiple workspaces'),
    ).not.toBeInTheDocument();
  });

  it('opens the plans modal from the upgrade action', async () => {
    renderSwitcher('free');

    const menu = await openSwitcher();

    fireEvent.click(
      within(menu).getByRole('button', { name: /upgrade plan/i }),
    );

    const dialog = await screen.findByRole('dialog', {
      name: 'Upgrade plans',
    });

    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText('Current tier: free')).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the plans modal when its close action is selected', async () => {
    renderSwitcher('creator_pro');

    const menu = await openSwitcher();

    await waitFor(() => {
      expect(
        within(menu).getByRole('button', {
          name: /upgrade to professional/i,
        }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      within(menu).getByRole('button', {
        name: /upgrade to professional/i,
      }),
    );

    const dialog = await screen.findByRole('dialog', {
      name: 'Upgrade plans',
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Close plans' }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Upgrade plans' }),
      ).not.toBeInTheDocument();
    });
  });

  it('closes the workspace menu when Escape is pressed', async () => {
    renderSwitcher('professional');

    await openSwitcher();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
  });

  it('closes the workspace menu when the user clicks outside it', async () => {
    mockSubscription('professional');

    render(
      <div>
        <WorkspaceSwitcher businessName="Bagg Studio" />
        <button type="button">Outside target</button>
      </div>,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Current workspace: Bagg Studio. Click to switch workspace.',
      }),
    );

    expect(await screen.findByRole('menu')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside target' }));

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
  });

  it('supports the plain variant without changing menu behaviour', async () => {
    renderSwitcher('professional', { variant: 'plain' });

    const trigger = screen.getByRole('button', {
      name: 'Current workspace: Bagg Studio. Click to switch workspace.',
    });

    expect(trigger).toHaveClass('min-h-11');
    expect(trigger).toHaveClass('min-w-0');

    expect(await openSwitcher()).toBeInTheDocument();
  });

  it('does not issue a subscription request more than once per mount', async () => {
    const fetchMock = renderSwitcher('professional');

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const trigger = screen.getByRole('button', {
      name: 'Current workspace: Bagg Studio. Click to switch workspace.',
    });

    fireEvent.click(trigger);
    fireEvent.click(trigger);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});