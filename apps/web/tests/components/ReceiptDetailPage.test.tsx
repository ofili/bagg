import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ReceiptDetailPage from '@/app/(app)/receipts/[id]/page';
import { BreadcrumbProvider } from '@/components/navigation/BreadcrumbContext';

import { json, mockFetch } from '../helpers/fetch';
import { navState, resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const RECEIPT = {
  id: 'r-1',
  bagg_reference: 'BAG-R1',
  receipt_number: 'RCT-0003',
  workspace_id: 'w-1',
  client_id: 'c-1',
  client_name: 'Ada Ltd',
  invoice_id: 'inv-1',
  invoice_number: 'INV-0042',
  sequence_number: 3,
  amount_paid_minor: 500_000,
  currency: 'NGN',
  payment_date: '2026-12-02',
  payment_method: 'bank_transfer',
  confirmation_source: 'manual',
  provider_reference: 'TRX-1',
  notes: null,
  is_verified: true,
  share_token: 'rtok',
  share_url: 'https://app.bagg.test/r/rtok',
  whatsapp_share_url: null,
  created_at: '2026-12-02T09:00:00Z',
  updated_at: '2026-12-02T09:00:00Z',
};

function routes() {
  return [
    { match: 'GET /api/receipts/r-1', respond: () => RECEIPT },
    {
      match: 'GET /api/documents/receipt/r-1/status',
      respond: () => json({ detail: 'not ready' }, 404),
    },
    { match: /^GET /, respond: () => [] },
  ];
}

function renderPage() {
  navState.params = { id: 'r-1' };

  return render(
    <Providers>
      <BreadcrumbProvider>
        <ReceiptDetailPage />
      </BreadcrumbProvider>
    </Providers>,
  );
}

beforeEach(() => {
  resetNavigation('/receipts/r-1');
  Object.assign(navigator, {
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

describe('Receipt detail header', () => {
  it('keeps share and copy visible and hides print behind More', async () => {
    mockFetch(routes());
    renderPage();

    expect(await screen.findAllByText('RCT-0003')).not.toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Share' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Copy link' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();

    fireEvent.click(
      screen.getAllByRole('button', { name: 'More receipt actions' })[0],
    );

    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
  });

  it('copies the public link from the secondary action', async () => {
    mockFetch(routes());
    renderPage();

    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Copy link' }))[0],
    );

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'https://app.bagg.test/r/rtok',
    );
  });

  it('offers no share or copy when there is no public link', async () => {
    mockFetch([
      {
        match: 'GET /api/receipts/r-1',
        respond: () => ({ ...RECEIPT, share_url: null, share_token: null }),
      },
      { match: /^GET /, respond: () => [] },
    ]);
    renderPage();

    expect(await screen.findAllByText('RCT-0003')).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    expect(
      screen.getAllByRole('button', { name: 'More receipt actions' }).length,
    ).toBeGreaterThan(0);
  });
});
