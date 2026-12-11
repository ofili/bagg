import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ControlPlaneAuditLog } from '@/components/control-plane/ControlPlaneAuditLog';

import { mockFetch } from '../helpers/fetch';

const events = [
  {
    id: 'event-1',
    actor_type: 'admin',
    actor_id: 'staff-1',
    action: 'admin.staff.invited',
    target_type: 'admin_user',
    target_id: 'staff-2',
    outcome: 'success',
    reason: 'New support agent.',
    metadata: {},
    correlation_id: 'request-1',
    occurred_at: '2026-12-01T09:00:00Z',
  },
  {
    id: 'event-2',
    actor_type: 'system',
    actor_id: null,
    action: 'billing.webhook.failed',
    target_type: 'workspace',
    target_id: 'ws-1',
    outcome: 'failure',
    reason: null,
    metadata: {},
    correlation_id: null,
    occurred_at: '2026-12-02T10:00:00Z',
  },
];

function auditListResponse(body = events) {
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json',
      'X-Total-Count': String(body.length),
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ControlPlaneAuditLog', () => {
  it('loads audit events with a total count and pagination', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/audit',
        respond: () => auditListResponse(),
      },
    ]);

    render(<ControlPlaneAuditLog />);

    expect(
      await screen.findByText('admin.staff.invited'),
    ).toBeInTheDocument();
    expect(screen.getByText('billing.webhook.failed')).toBeInTheDocument();
    expect(screen.getByText('2 matching events.')).toBeInTheDocument();
    expect(
      await screen.findByText(/Request request-1/),
    ).toBeInTheDocument();
  });

  it('applies filters, exports the same filters as CSV, and reloads', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/audit/export',
        respond: () =>
          new Response('id,action\n1,admin.staff.invited', {
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition':
                'attachment; filename="platform-audit.csv"',
            },
          }),
      },
      {
        match: 'GET /api/control/v1/audit',
        respond: () => auditListResponse([events[0]]),
      },
    ]);

    render(<ControlPlaneAuditLog />);

    await screen.findByText('admin.staff.invited');

    fireEvent.change(screen.getByLabelText(/Exact action/), {
      target: { value: ' admin.staff.invited ' },
    });
    fireEvent.click(
      screen.getByRole('combobox', { name: /Outcome/ }),
    );
    fireEvent.click(screen.getByRole('option', { name: 'Failure' }));
    fireEvent.change(screen.getByLabelText(/Target type/), {
      target: { value: 'workspace' },
    });
    fireEvent.change(screen.getByLabelText(/^From/), {
      target: { value: '2026-12-01' },
    });
    fireEvent.change(screen.getByLabelText(/^To/), {
      target: { value: '2026-12-09' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Apply filters' }),
    );

    expect(
      await screen.findByText('1 matching event.'),
    ).toBeInTheDocument();

    const listCall = fetchMock.calls
      .filter(
        (call) =>
          call.method === 'GET' &&
          call.url.startsWith('/api/control/v1/audit?'),
      )
      .at(-1);

    expect(listCall?.url).toContain('action=admin.staff.invited');
    expect(listCall?.url).toContain('outcome=failure');
    expect(listCall?.url).toContain('target_type=workspace');
    expect(listCall?.url).toContain('from_date=2026-12-01');
    expect(listCall?.url).toContain('to_date=2026-12-09');
    expect(listCall?.url).toContain('limit=25');
    expect(listCall?.url).toContain('offset=0');

    fireEvent.click(
      screen.getByRole('button', { name: /Export CSV/ }),
    );

    expect(
      await screen.findByText(/Audit export prepared/),
    ).toBeInTheDocument();

    const exportCall = fetchMock.calls.find((call) =>
      call.url.startsWith('/api/control/v1/audit/export?'),
    );

    expect(exportCall?.url).toContain('action=admin.staff.invited');
    expect(exportCall?.url).toContain('outcome=failure');
    expect(exportCall?.url).toContain('target_type=workspace');
    expect(new Headers(exportCall?.init?.headers).get('Accept')).toBe(
      'text/csv',
    );
  });

  it('resets filters to the unfiltered audit stream', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/audit',
        respond: () => auditListResponse(),
      },
    ]);

    render(<ControlPlaneAuditLog />);

    await screen.findByText('admin.staff.invited');

    fireEvent.change(screen.getByLabelText(/Exact action/), {
      target: { value: 'admin.staff.invited' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Apply filters' }),
    );

    await screen.findByText('2 matching events.');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));

    await screen.findByText('2 matching events.');

    const lastCall = fetchMock.calls
      .filter(
        (call) =>
          call.method === 'GET' &&
          call.url.startsWith('/api/control/v1/audit?'),
      )
      .at(-1);

    expect(lastCall?.url).toBe(
      '/api/control/v1/audit?limit=25&offset=0',
    );
  });
});
