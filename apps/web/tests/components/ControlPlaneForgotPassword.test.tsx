import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneForgotPassword } from '@/components/control-plane/ControlPlaneForgotPassword';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneForgotPassword', () => {
  beforeEach(() => resetNavigation('/control/forgot-password'));

  it('requests a reset link with the normalised staff email', async () => {
    const fetchMock = mockFetch([
      {
        match: 'POST /api/control/v1/auth/password/forgot',
        respond: () => ({
          message:
            'If that email belongs to an active staff account, a reset link is on its way.',
        }),
      },
    ]);

    render(<ControlPlaneForgotPassword />);

    fireEvent.change(screen.getByLabelText(/Staff email/), {
      target: { value: '  Ada@Bagg.App ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/ }));

    expect(
      await screen.findByText('Check your inbox'),
    ).toBeInTheDocument();

    const body = JSON.parse(
      String(
        fetchMock.calls.find(
          (call) => call.url === '/api/control/v1/auth/password/forgot',
        )?.init?.body,
      ),
    );

    expect(body).toEqual({ email: 'ada@bagg.app' });
  });

  it('stays on the form and shows the server reason when the request fails', async () => {
    mockFetch([
      {
        match: 'POST /api/control/v1/auth/password/forgot',
        respond: () =>
          json({ detail: 'Too many reset requests. Try again later.' }, 429),
      },
    ]);

    render(<ControlPlaneForgotPassword />);

    fireEvent.change(screen.getByLabelText(/Staff email/), {
      target: { value: 'ada@bagg.app' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/ }));

    expect(
      await screen.findByText('Too many reset requests. Try again later.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Check your inbox'),
    ).not.toBeInTheDocument();
  });
});
