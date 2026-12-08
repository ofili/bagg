import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SettingsPage from '@/app/(app)/settings/page';
import { ThemeProvider } from '@/components/theme/theme-provider';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { resetNavigation, router } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

/*
 * Closing an account is the one thing on this page that cannot be undone, so
 * it is pinned from the outside before the section moves into its own
 * component: what is required before the request, what is sent, what happens
 * when the code is rejected, and what happens when it is accepted.
 */

function routes(extra: FetchRoute[] = []): FetchRoute[] {
  return [
    {
      match: 'GET /api/workspaces/current',
      respond: () => ({
        business_name: 'Bagg Studio',
        tax_id: 'TIN-1',
        brand_color: '#FF7A1A',
        default_currency: 'NGN',
        country: 'NG',
        address: 'Lagos',
      }),
    },
    {
      match: 'GET /api/billing/subscription',
      respond: () => ({ tier: 'free', status: 'active', cancel_at_period_end: false }),
    },
    {
      match: 'GET /api/billing/credits',
      respond: () => ({
        balance: 0,
        tier: 'free',
        free_sends_used_this_month: 0,
        free_sends_limit: 5,
      }),
    },
    {
      match: 'GET /api/reminders/settings',
      respond: () => ({ workspace_id: 'w-1', auto_remind: true, schedules: [] }),
    },
    ...extra,
  ];
}

/** The page loads its workspace before it can render the form. */
async function mount() {
  render(<SettingsPage />, {
    wrapper: ({ children }) => (
      <Providers>
        <ThemeProvider>{children}</ThemeProvider>
      </Providers>
    ),
  });

  await screen.findByDisplayValue('Bagg Studio');
}

async function openDeactivationSheet() {
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate account' }));

  const phrase = await screen.findByLabelText(/confirmation phrase/i);

  return { phrase, form: phrase.closest('form') as HTMLFormElement };
}

/**
 * The step-up prompt is a native dialog. Radix keeps the page behind the
 * closing sheet marked aria-hidden in jsdom, where transitions never end, so
 * role lookups inside it pass `hidden: true`.
 */
function stepUpDialog(): HTMLDialogElement {
  return screen.getByRole('heading', {
    name: 'Security verification',
    hidden: true,
  }).closest('dialog') as HTMLDialogElement;
}

function bodyOf(call: { init?: RequestInit } | undefined) {
  return JSON.parse(String(call?.init?.body ?? '{}'));
}

describe('Settings page: deactivating an account', () => {
  beforeEach(() => {
    resetNavigation('/settings');
  });

  it('will not start until the confirmation phrase matches exactly', async () => {
    mockFetch(routes());
    await mount();

    const { phrase, form } = await openDeactivationSheet();
    const continueButton = within(form).getByRole('button', { name: 'Continue' });

    expect(continueButton).toBeDisabled();

    fireEvent.change(phrase, { target: { value: 'delete my account' } });
    expect(continueButton).toBeDisabled();

    fireEvent.change(phrase, { target: { value: 'DELETE MY ACCOUNT' } });
    expect(continueButton).toBeEnabled();
  });

  it('asks the server for a challenge, verifies it, then leaves for sign-in', async () => {
    const fetchMock = mockFetch(
      routes([
        {
          match: 'POST /api/security/step-up/request',
          respond: () =>
            json({
              challenge_id: 'chl-1',
              operation_id: 'op-1',
              expires_in_seconds: 300,
              message: 'A security verification code has been queued for delivery.',
              code: '123456',
            }),
        },
        {
          match: 'POST /api/security/step-up/verify',
          respond: () => ({ verified: true }),
        },
        {
          match: 'POST /api/compliance/delete-account',
          respond: () => ({ status: 'deactivated' }),
        },
      ]),
    );

    await mount();

    const { phrase, form } = await openDeactivationSheet();
    fireEvent.change(phrase, { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(stepUpDialog().open).toBe(true));

    // The challenge is requested for this account, carrying the phrase, so
    // the deletion itself cannot be re-pointed at anything else.
    const challengeCall = fetchMock.calls.find((call) =>
      call.url.includes('/security/step-up/request'),
    );

    expect(bodyOf(challengeCall)).toEqual({
      purpose: 'account_deletion',
      resource_type: 'account',
      resource_id: null,
      payload: {
        action: 'delete_account',
        confirmation_phrase: 'DELETE MY ACCOUNT',
      },
    });

    fireEvent.click(
      within(stepUpDialog()).getByRole('button', {
        name: 'Confirm deletion',
        hidden: true,
      }),
    );

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));

    const paths = fetchMock.calls.map((call) => `${call.method} ${call.url}`);

    expect(paths).toContain('POST /api/security/step-up/verify');
    expect(paths).toContain('POST /api/compliance/delete-account');

    // Verify before delete: a failed challenge must never reach the endpoint
    // that removes the account.
    expect(paths.indexOf('POST /api/security/step-up/verify')).toBeLessThan(
      paths.indexOf('POST /api/compliance/delete-account'),
    );

    const deleteCall = fetchMock.calls.find((call) =>
      call.url.includes('/compliance/delete-account'),
    );

    expect(bodyOf(deleteCall)).toEqual({
      challenge_id: 'chl-1',
      confirmation_phrase: 'DELETE MY ACCOUNT',
    });
  });

  it('keeps the account when the code is rejected', async () => {
    const fetchMock = mockFetch(
      routes([
        {
          match: 'POST /api/security/step-up/request',
          respond: () =>
            json({ challenge_id: 'chl-1', operation_id: 'op-1', code: '' }),
        },
        {
          match: 'POST /api/security/step-up/verify',
          respond: () => json({ detail: 'That code has expired.' }, 400),
        },
      ]),
    );

    await mount();

    const { phrase, form } = await openDeactivationSheet();
    fireEvent.change(phrase, { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(stepUpDialog().open).toBe(true));

    fireEvent.change(
      within(stepUpDialog()).getByLabelText(/verification code/i),
      { target: { value: '654321' } },
    );
    fireEvent.click(
      within(stepUpDialog()).getByRole('button', {
        name: 'Confirm deletion',
        hidden: true,
      }),
    );

    expect(await screen.findByText('That code has expired.')).toBeInTheDocument();
    expect(stepUpDialog().open).toBe(true);
    expect(
      fetchMock.calls.some((call) =>
        call.url.includes('/compliance/delete-account'),
      ),
    ).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
