import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneSecurity } from '@/components/control-plane/ControlPlaneSecurity';

import { mockFetch } from '../helpers/fetch';
import { resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () =>
  (await import('../helpers/navigation')).navigationMock,
);

describe('ControlPlaneSecurity', () => {
  beforeEach(() => {
    resetNavigation('/control/security');
  });

  it('renders security incidents, risk events, and supports escalation', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/security/overview',
        respond: () => ({
          incidents: [
            {
              id: 'sinc_1',
              title: 'Brute force attempt',
              summary: 'Multiple failed MFA attempts.',
              severity: 'high',
              status: 'open',
              target_type: 'customer_user',
              target_id: 'usr_1',
              assigned_to_admin_id: null,
              assigned_to_email: null,
              resolution_notes: null,
              created_at: '2026-12-06T23:00:00Z',
            },
          ],
          security_events: [
            {
              id: 'aud_1',
              user_id: 'usr_1',
              workspace_id: null,
              event_type: 'login_failed',
              outcome: 'failure',
              risk_level: 'high',
              ip_address: '198.51.100.10',
              correlation_id: null,
              created_at: '2026-12-06T22:55:00Z',
            },
          ],
          staff_alerts: [],
          abuse_reports: [],
          locked_staff: [],
          assignees: [],
        }),
      },
      {
        match: 'POST /api/control/v1/security/incidents/sinc_1/triage',
        respond: () => ({
          id: 'sinc_1',
          status: 'escalated',
          assigned_to_admin_id: null,
        }),
      },
    ]);

    render(<ControlPlaneSecurity />);

    expect(
      await screen.findByText('Brute force attempt'),
    ).toBeInTheDocument();
    expect(screen.getByText('Risk: high')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Escalate' }));

    expect(
      await screen.findByText('Incident updated to escalated.'),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        fetchMock.calls.some(
          (call) =>
            call.method === 'POST' &&
            call.url ===
              '/api/control/v1/security/incidents/sinc_1/triage',
        ),
      ).toBe(true);
    });
  });
});
