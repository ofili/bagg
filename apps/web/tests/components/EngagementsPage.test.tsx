import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import EngagementsPage from '@/app/(app)/engagements/page';

import { json, mockFetch } from '../helpers/fetch';

const engagement = (over: Record<string, unknown> = {}) => ({
  id: 'e-1',
  bagg_reference: 'ENG-0001',
  workspace_id: 'w-1',
  client_id: 'c-1',
  title: 'Brand identity for Ada Ltd',
  engagement_type: 'project',
  status: 'active',
  currency: 'NGN',
  created_at: '2026-11-04T10:00:00Z',
  effective_expense_cap_minor: 50_000_000,
  ...over,
});

describe('Engagements page', () => {
  it('shows a card per engagement, linking to it, with its state and expense cap', async () => {
    mockFetch([
      {
        match: 'GET /api/engagements',
        respond: () => [engagement(), engagement({ id: 'e-2', title: 'Retainer', status: 'on_hold', effective_expense_cap_minor: null })],
      },
    ]);
    render(<EngagementsPage />);

    const first = await screen.findByRole('link', { name: /Brand identity for Ada Ltd/ });

    expect(first).toHaveAttribute('href', '/engagements/e-1');
    expect(within(first).getByText('ENG-0001')).toBeInTheDocument();
    expect(within(first).getByText('active')).toHaveClass('text-grape-ink');
    expect(within(first).getByText(/₦500,000/)).toBeInTheDocument();
    expect(within(first).getByText('Created 4 Nov 2026')).toBeInTheDocument();

    const second = screen.getByRole('link', { name: /Retainer/ });
    expect(within(second).getByText('on hold')).toBeInTheDocument();
    expect(within(second).queryByText(/Expense cap/)).not.toBeInTheDocument();
  });

  it('marks every card with the Engagements icon', async () => {
    mockFetch([{ match: 'GET /api/engagements', respond: () => [engagement(), engagement({ id: 'e-2' })] }]);
    const { container } = render(<EngagementsPage />);

    await screen.findAllByRole('link');

    expect(container.querySelectorAll('.bg-grape')).toHaveLength(2);
  });

  it('explains how engagements appear when there are none', async () => {
    mockFetch([{ match: 'GET /api/engagements', respond: () => [] }]);
    render(<EngagementsPage />);

    expect(await screen.findByText('No engagements yet')).toBeInTheDocument();
    expect(screen.getByText(/When a client accepts a quote, an engagement is created automatically/)).toBeInTheDocument();
  });

  it('shows the reason on failure and lets the person try again', async () => {
    let healthy = false;
    const fetchMock = mockFetch([
      {
        match: 'GET /api/engagements',
        respond: () => (healthy ? [engagement()] : json({ detail: 'Engagements are unavailable' }, 503)),
      },
    ]);
    render(<EngagementsPage />);

    expect(await screen.findByText('Engagements are unavailable')).toBeInTheDocument();

    healthy = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('link', { name: /Brand identity/ })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.calls).toHaveLength(2));
  });
});
