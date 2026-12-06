import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneOperations } from '@/components/control-plane/ControlPlaneOperations';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneOperations', () => {
  beforeEach(() => {
    resetNavigation('/control/operations');
  });

  it('lists failed communications and queues a retry', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/operations/background',
        respond: () => ({
          status: 'healthy',
          generated_at: '2026-12-06T22:00:00Z',
          workers: {
            required: ['scheduler', 'email', 'document'],
            health: {
              scheduler: { status: 'healthy' },
              email: { status: 'healthy' },
              document: { status: 'healthy' },
            },
          },
        }),
      },
      {
        match: 'GET /api/control/v1/operations/failures',
        respond: () => ({
          emails: [
            {
              id: 'eml_1',
              message_type: 'invoice_sent',
              aggregate_id: 'inv_1',
              status: 'failed',
              attempts: 3,
              last_error_code: 'smtp_timeout',
              failed_at: '2026-12-06T21:55:00Z',
              created_at: '2026-12-06T21:50:00Z',
            },
          ],
          document_jobs: [],
        }),
      },
      {
        match: 'POST /api/control/v1/operations/communications/eml_1/retry',
        respond: () => ({ message: 'Communication queued for retry.' }),
      },
    ]);

    render(<ControlPlaneOperations />);

    expect(await screen.findByText('invoice_sent')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry email' }));

    expect(
      await screen.findByText('Communication queued for retry.'),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        fetchMock.calls.some(
          (call) =>
            call.method === 'POST' &&
            call.url ===
              '/api/control/v1/operations/communications/eml_1/retry',
        ),
      ).toBe(true);
    });
  });
});
