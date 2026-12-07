import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import PaymentSettingsPage from '@/app/(app)/settings/payments/page';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const GOOD = {
  id: 'p-1',
  currency: 'NGN',
  bank_name: 'GTBank',
  account_name: 'Ada Obi',
  account_number: '0123456789',
  is_default: true,
  is_usable: true,
  methods: ['bank_transfer'],
};

const BROKEN = { id: 'p-2', currency: 'USD', bank_name: 'Chase', is_default: false, is_usable: false, methods: ['bank_transfer'] };

function renderPage() {
  resetNavigation('/settings/payments');
  return render(
    <Providers>
      <PaymentSettingsPage />
    </Providers>,
  );
}

describe('Payment settings page', () => {
  it('lists each profile, marking the default and flagging the incomplete one', async () => {
    mockFetch([
      { match: 'GET /api/payments/profiles', respond: () => [GOOD, BROKEN] },
      { match: /^GET /, respond: () => [] },
    ]);
    renderPage();

    expect((await screen.findAllByText('GTBank')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Default').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Incomplete').length).toBeGreaterThan(0);
  });

  it('shows why when profiles cannot be loaded', async () => {
    mockFetch([
      { match: 'GET /api/payments/profiles', respond: () => json({ detail: 'Payments are unavailable.' }, 503) },
      { match: /^GET /, respond: () => [] },
    ]);
    renderPage();

    expect(await screen.findByText('Payments are unavailable.')).toBeInTheDocument();
  });

  it('warns about a saved link that clients would open unencrypted', async () => {
    mockFetch([
      {
        match: 'GET /api/payments/profiles',
        respond: () => [
          {
            id: 'p-3',
            currency: 'NGN',
            payment_link: 'http://pay.example.com/ada',
            is_default: true,
            is_usable: true,
            methods: ['payment_link'],
          },
        ],
      },
      { match: /^GET /, respond: () => [] },
    ]);
    renderPage();

    expect(await screen.findByText(/starts with http:\/\//)).toBeInTheDocument();
  });

  it('does not warn about an https link', async () => {
    mockFetch([
      {
        match: 'GET /api/payments/profiles',
        respond: () => [
          {
            id: 'p-4',
            currency: 'NGN',
            payment_link: 'https://pay.example.com/ada',
            is_default: true,
            is_usable: true,
            methods: ['payment_link'],
          },
        ],
      },
      { match: /^GET /, respond: () => [] },
    ]);
    renderPage();

    expect(await screen.findByText('https://pay.example.com/ada')).toBeInTheDocument();
    expect(screen.queryByText(/starts with http:\/\//)).not.toBeInTheDocument();
  });
});
