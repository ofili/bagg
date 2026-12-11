
const CONTROL_PLANE_API_BASE = '/api/control/v1';

type RequestOptions = Omit<RequestInit, 'credentials' | 'cache'>;

type ApiErrorBody = {
  detail?: string;
  message?: string;
};

export class ControlPlaneApiError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? `Control Plane request failed (${status})`);
    this.name = 'ControlPlaneApiError';
    this.status = status;
  }
}

/**
 * Staff-only HTTP boundary.
 *
 * - Never uses the customer API helper.
 * - Always includes cookies for the staff session.
 * - Never allows browser caching of staff responses.
 * - Resolves against the Control Plane API namespace only.
 */
export async function controlPlaneRequest(
  path: string,
  options: RequestOptions = {},
): Promise<Response> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('Control Plane API paths must be absolute API paths.');
  }

  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(
    `${CONTROL_PLANE_API_BASE}${path}`,
    {
      ...options,
      headers,
      credentials: 'include',
      cache: 'no-store',
    },
  );

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;

    throw new ControlPlaneApiError(
      response.status,
      body.detail ||
        body.message ||
        `Control Plane request failed (${response.status})`,
    );
  }

  return response;
}

export async function controlPlaneGetJson<T>(
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await controlPlaneRequest(path, {
    method: 'GET',
    signal,
  });

  return (await response.json()) as T;
}

export async function controlPlanePostJson<T>(
  path: string,
  body?: unknown,
  headers?: HeadersInit,
): Promise<T> {
  const requestHeaders = new Headers(headers);

  if (body !== undefined) {
    requestHeaders.set('Content-Type', 'application/json');
  }

  const response = await controlPlaneRequest(path, {
    method: 'POST',
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  return (await response.json()) as T;
}

export async function controlPlanePatchJson<T>(
  path: string,
  body: unknown,
  headers?: HeadersInit,
): Promise<T> {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('Content-Type', 'application/json');

  const response = await controlPlaneRequest(path, {
    method: 'PATCH',
    headers: requestHeaders,
    body: JSON.stringify(body),
  });

  return (await response.json()) as T;
}

export type ControlPlaneListResponse<T> = {
  data: T;
  total: number | null;
};

export async function controlPlaneGetJsonWithTotal<T>(
  path: string,
  signal?: AbortSignal,
): Promise<ControlPlaneListResponse<T>> {
  const response = await controlPlaneRequest(path, {
    method: 'GET',
    signal,
  });

  const data = (await response.json()) as T;
  const rawTotal = response.headers.get('X-Total-Count');
  const parsedTotal = rawTotal === null ? Number.NaN : Number(rawTotal);

  return {
    data,
    total: Number.isFinite(parsedTotal) ? parsedTotal : null,
  };
}

export async function controlPlaneDownload(
  path: string,
): Promise<{
  blob: Blob;
  filename: string;
  truncated: boolean;
}> {
  const response = await controlPlaneRequest(path, {
    method: 'GET',
    headers: { Accept: 'text/csv' },
  });

  const disposition = response.headers.get('Content-Disposition') ?? '';
  const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1];

  return {
    blob: await response.blob(),
    filename: filename || 'control-plane-export.csv',
    truncated:
      response.headers.get('X-Export-Truncated') === 'true',
  };
}

export async function controlPlaneDeleteJson<T>(
  path: string,
): Promise<T> {
  const response = await controlPlaneRequest(path, {
    method: 'DELETE',
  });

  return (await response.json()) as T;
}
