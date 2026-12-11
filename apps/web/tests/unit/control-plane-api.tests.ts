import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  controlPlaneDownload,
  controlPlaneGetJson,
  controlPlaneGetJsonWithTotal,
  controlPlanePatchJson,
  controlPlanePostJson,
  controlPlaneRequest,
} from '@/lib/control-plane-api';

import { json, mockFetch } from '../helpers/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Control Plane API boundary', () => {
  it('routes requests through the staff API namespace', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/analytics/overview',
        respond: () => ({ account_count: 12 }),
      },
    ]);

    const result = await controlPlaneGetJson<{ account_count: number }>(
      '/analytics/overview?from_date=2026-11-01',
    );

    expect(result).toEqual({ account_count: 12 });
    expect(fetchMock.calls[0].url).toBe(
      '/api/control/v1/analytics/overview?from_date=2026-11-01',
    );
  });

  it('always includes cookies and disables browser caching', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/auth/me',
        respond: () => ({
          id: 'staff-1',
          email: 'staff@bagg.example',
          full_name: 'Staff Member',
          status: 'active',
        }),
      },
    ]);

    await controlPlaneGetJson('/auth/me');

    const init = fetchMock.calls[0].init;

    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    });
  });

  it('sets the JSON accept header and preserves caller headers', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/health',
        respond: () => ({ status: 'ok' }),
      },
    ]);

    await controlPlaneRequest('/health', {
      headers: {
        'X-Request-ID': 'request-123',
      },
    });

    const headers = new Headers(fetchMock.calls[0].init?.headers);

    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.get('X-Request-ID')).toBe('request-123');
  });

  it('sends JSON bodies through the staff API boundary', async () => {
    const fetchMock = mockFetch([
      {
        match: 'POST /api/control/v1/example',
        respond: () => ({ accepted: true }),
      },
    ]);

    await controlPlanePostJson('/example', {
      action: 'review',
      target_id: 'workspace-123',
    });

    const init = fetchMock.calls[0].init;
    const headers = new Headers(init?.headers);

    expect(init?.method).toBe('POST');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      action: 'review',
      target_id: 'workspace-123',
    });
    expect(init).toMatchObject({
      credentials: 'include',
      cache: 'no-store',
    });
  });

  it('throws ControlPlaneApiError with the server status and detail', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/analytics/overview',
        respond: () =>
          json(
            { detail: 'Staff permission required.' },
            403,
          ),
      },
    ]);

    await expect(
      controlPlaneGetJson('/analytics/overview'),
    ).rejects.toMatchObject({
      name: 'ControlPlaneApiError',
      status: 403,
      message: 'Staff permission required.',
    });
  });

  it('uses the server message when detail is absent', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/example',
        respond: () => json({ message: 'Request rejected.' }, 422),
      },
    ]);

    await expect(
      controlPlaneGetJson('/example'),
    ).rejects.toMatchObject({
      status: 422,
      message: 'Request rejected.',
    });
  });

  it('uses a safe fallback when an error response is not JSON', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/example',
        respond: () =>
          new Response('Upstream failure', {
            status: 502,
          }),
      },
    ]);

    await expect(
      controlPlaneGetJson('/example'),
    ).rejects.toMatchObject({
      name: 'ControlPlaneApiError',
      status: 502,
      message: 'Control Plane request failed (502)',
    });
  });

  it('rejects protocol-relative and external paths', async () => {
    const fetchMock = vi.fn();

    vi.stubGlobal('fetch', fetchMock);

    await expect(
      controlPlaneRequest('//evil.example/api'),
    ).rejects.toThrow(
      'Control Plane API paths must be absolute API paths.',
    );

    await expect(
      controlPlaneRequest('https://evil.example/api'),
    ).rejects.toThrow(
      'Control Plane API paths must be absolute API paths.',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends PATCH bodies as JSON', async () => {
    const fetchMock = mockFetch([
      {
        match: 'PATCH /api/control/v1/settings',
        respond: () => ({ session_hours: 24 }),
      },
    ]);

    await controlPlanePatchJson('/settings', {
      session_hours: 24,
      reason: 'Tighten staff session policy.',
    });

    const init = fetchMock.calls[0].init;
    const headers = new Headers(init?.headers);

    expect(init?.method).toBe('PATCH');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      session_hours: 24,
      reason: 'Tighten staff session policy.',
    });
  });

  it('reads the total count from list responses', async () => {
    mockFetch([
      {
        match: 'GET /api/control/v1/audit',
        respond: () =>
          new Response(JSON.stringify([{ id: 'event-1' }]), {
            headers: {
              'Content-Type': 'application/json',
              'X-Total-Count': '37',
            },
          }),
      },
    ]);

    const result = await controlPlaneGetJsonWithTotal<
      Array<{ id: string }>
    >('/audit?limit=25');

    expect(result.data).toEqual([{ id: 'event-1' }]);
    expect(result.total).toBe(37);
  });

  it('downloads CSV exports with the attachment filename', async () => {
    const fetchMock = mockFetch([
      {
        match: 'GET /api/control/v1/audit/export',
        respond: () =>
          new Response('id,action\n1,test.event', {
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition':
                'attachment; filename="platform-audit.csv"',
            },
          }),
      },
    ]);

    const result = await controlPlaneDownload(
      '/audit/export?outcome=success',
    );

    const headers = new Headers(fetchMock.calls[0].init?.headers);

    expect(headers.get('Accept')).toBe('text/csv');
    expect(result.filename).toBe('platform-audit.csv');
    expect(await result.blob.text()).toBe('id,action\n1,test.event');
  });
});