import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneBilling } from '@/components/control-plane/ControlPlaneBilling';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneBilling', () => {
  beforeEach(() => {
    resetNavigation('/control/billing');
  });

  it('renders subscriptions, checkouts, and webhook reconciliation issues', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/billing/overview',
        respond: () => ({
          subscriptions: [
            {
              id: 'sub_1',
              workspace_id: 'ws_1',
              business_name: 'Studio One',
              tier: 'creator_pro',
              status: 'active',
              plan_code: 'creator_pro',
              currency: 'NGN',
              amount_minor: 150000,
              billing_interval: 'monthly',
              processor: 'paystack',
              processor_subscription_code: 'SUB_123',
              current_period_end: null,
              cancel_at_period_end: false,
              dunning_attempts: 0,
            },
          ],
          checkouts: [
            {
              id: 'bco_1',
              workspace_id: 'ws_1',
              business_name: 'Studio One',
              provider: 'paystack',
              provider_reference: 'ref_failed_1',
              provider_transaction_id: null,
              purchase_type: 'subscription',
              plan_code: 'creator_pro',
              pack_code: null,
              currency: 'NGN',
              amount_minor: 150000,
              status: 'failed',
              failure_reason: 'Card declined',
              paid_at: null,
              created_at: '2026-12-06T20:00:00Z',
            },
          ],
          webhook_issues: [],
        }),
      },
    ]);

    render(<ControlPlaneBilling />);

    expect(
      await screen.findByText('creator_pro'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/SUB_123/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Ref: ref_failed_1 · Failure: Card declined/i),
    ).toBeInTheDocument();
  });
});
