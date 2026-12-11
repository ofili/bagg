import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneAttachments } from '@/components/control-plane/ControlPlaneAttachments';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';
import { completeStepUp, stepUpRoutes, STEP_UP_PROOF } from '../helpers/step-up';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneAttachments', () => {
  beforeEach(() => {
    resetNavigation('/control/attachments');
  });

  it('lists attachments and quarantines with a reason', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/attachments',
        respond: () => ({
          attachments: [
            {
              id: 'att_1',
              workspace_id: 'ws_1',
              entity_type: 'expense',
              entity_id: 'exp_1',
              filename: 'receipt.pdf',
              content_type: 'application/pdf',
              size_bytes: 2048,
              sha256_hex: 'a'.repeat(64),
              storage_key: 'ws/ws_1/receipt.pdf',
              status: 'active',
              access_policy: 'workspace_private',
              retention_until: null,
              quarantine_reason: null,
              created_at: '2026-12-06T23:00:00Z',
            },
          ],
          policy: {
            allowed_content_types: ['application/pdf', 'image/png'],
            max_size_bytes: 26214400,
          },
        }),
      },
      {
        match: 'POST /api/control/v1/attachments/att_1/quarantine',
        respond: () => ({ id: 'att_1', status: 'quarantined' }),
      },
      ...stepUpRoutes(),
    ]);

    render(<ControlPlaneAttachments />);

    expect(await screen.findByText('receipt.pdf')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/action reason/i), {
      target: { value: 'Suspicious file upload' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Quarantine' }));

    await completeStepUp();

    expect(
      await screen.findByText('Quarantined receipt.pdf.'),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        fetchMock.calls.some(
          (call) =>
            call.method === 'POST' &&
            call.url === '/api/control/v1/attachments/att_1/quarantine',
        ),
      ).toBe(true);
    });

    const mutation = fetchMock.calls.find(
      (call) =>
        call.method === 'POST' &&
        call.url === '/api/control/v1/attachments/att_1/quarantine',
    );
    const headers = new Headers(mutation?.init?.headers);
    expect(headers.get('X-Admin-Step-Up-Proof')).toBe(STEP_UP_PROOF);
  });
});
