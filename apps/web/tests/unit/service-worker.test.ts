// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * public/sw.js caches static assets for speed and shows an offline page.
 * Its most important job is what it refuses to touch: personal and financial
 * data. These tests load the real file and drive its event handlers.
 */

const ORIGIN = 'https://app.bagg.test';
const SOURCE = fs.readFileSync(path.resolve(__dirname, '../../public/sw.js'), 'utf8');

type Handler = (event: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any

const pathOf = (input: string | { url: string }) =>
  typeof input === 'string' ? input : new URL(input.url).pathname;

function createCaches() {
  const stores = new Map<string, Map<string, Response>>();

  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;

    return {
      addAll: async (urls: string[]) => {
        for (const url of urls) store.set(url, new Response(`precached ${url}`));
      },
      match: async (request: string | { url: string }) => store.get(pathOf(request))?.clone(),
      put: vi.fn(async (request: { url: string }, response: Response) => {
        store.set(pathOf(request), response);
      }),
      keys: async () => [...store.keys()].map((key) => ({ url: `${ORIGIN}${key}` })),
      delete: async (request: { url: string }) => store.delete(pathOf(request)),
    };
  };

  return {
    stores,
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
}

function load() {
  const handlers: Record<string, Handler> = {};
  const caches = createCaches();
  const networkFetch = vi.fn();

  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => {
      handlers[type] = handler;
    },
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
  };

  vm.runInNewContext(SOURCE, {
    self,
    caches,
    fetch: networkFetch,
    Response,
    URL,
    Promise,
    Headers,
  });

  return { handlers, caches, self, networkFetch };
}

function fetchEvent(
  url: string,
  { method = 'GET', mode = 'cors', range = false }: { method?: string; mode?: string; range?: boolean } = {},
) {
  const headers = new Headers(range ? { range: 'bytes=0-10' } : {});
  const event = {
    request: { url: `${ORIGIN}${url}`, method, mode, headers },
    respondWith: vi.fn(),
  };
  return event;
}

function basic(body = 'x', status = 200) {
  const response = new Response(body, { status });
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
}

async function answered(event: ReturnType<typeof fetchEvent>) {
  return (await event.respondWith.mock.calls[0][0]) as Response;
}

const cachedPaths = (caches: ReturnType<typeof createCaches>) =>
  [...(caches.stores.get('bagg-static-v1')?.keys() ?? [])];

describe('install and activate', () => {
  it('precaches the offline page and icons, then takes over immediately', async () => {
    const { handlers, caches, self } = load();
    const event = { waitUntil: vi.fn() };

    handlers.install(event);
    await event.waitUntil.mock.calls[0][0];

    expect(cachedPaths(caches)).toEqual(['/offline.html', '/icons/icon-192.png', '/icons/icon-512.png', '/icon.svg']);
    expect(self.skipWaiting).toHaveBeenCalled();
  });

  it('removes older Bagg caches but leaves other apps\' caches alone', async () => {
    const { handlers, caches, self } = load();
    await caches.open('bagg-static-v0');
    await caches.open('bagg-static-v1');
    await caches.open('someone-elses-cache');

    const event = { waitUntil: vi.fn() };
    handlers.activate(event);
    await event.waitUntil.mock.calls[0][0];

    expect([...caches.stores.keys()].sort()).toEqual(['bagg-static-v1', 'someone-elses-cache']);
    expect(self.clients.claim).toHaveBeenCalled();
  });
});

describe('what it never touches (privacy)', () => {
  let ctx: ReturnType<typeof load>;
  beforeEach(() => {
    ctx = load();
  });

  it.each([
    '/api/invoices',
    '/api/invoices/abc/payments',
    '/api/auth/me',
    '/api/clients?q=ada',
  ])('leaves GET %s to the network: invoices, clients and payment state are never cached', (url) => {
    const event = fetchEvent(url);
    ctx.handlers.fetch(event);
    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('ignores anything that is not a GET', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const event = fetchEvent('/_next/static/app.js', { method });
      ctx.handlers.fetch(event);
      expect(event.respondWith, method).not.toHaveBeenCalled();
    }
  });

  it('ignores other origins, such as payment providers', () => {
    const event = fetchEvent('/x');
    event.request.url = 'https://checkout.paystack.com/_next/static/app.js';
    ctx.handlers.fetch(event);
    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('ignores range requests', () => {
    const event = fetchEvent('/_next/static/video.mp4', { range: true });
    ctx.handlers.fetch(event);
    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('does not intercept ordinary non-navigation requests for pages or data', () => {
    for (const url of ['/dashboard', '/invoices?page=2', '/i/some-token', '/manifest.json']) {
      const event = fetchEvent(url);
      ctx.handlers.fetch(event);
      expect(event.respondWith, url).not.toHaveBeenCalled();
    }
  });

  it('never stores a page: navigations go to the network and are not cached', async () => {
    ctx.networkFetch.mockResolvedValue(basic('<html>signed-in page</html>'));
    const event = fetchEvent('/invoices', { mode: 'navigate' });

    ctx.handlers.fetch(event);
    const response = await answered(event);

    expect(await response.text()).toBe('<html>signed-in page</html>');
    expect(ctx.caches.stores.size).toBe(0); // nothing was even opened for writing
  });
});

describe('offline behaviour', () => {
  it('shows the offline page when a page navigation fails', async () => {
    const ctx = load();
    const install = { waitUntil: vi.fn() };
    ctx.handlers.install(install);
    await install.waitUntil.mock.calls[0][0];

    ctx.networkFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const event = fetchEvent('/dashboard', { mode: 'navigate' });
    ctx.handlers.fetch(event);

    expect(await (await answered(event)).text()).toBe('precached /offline.html');
  });

  it('fails cleanly, instead of crashing, if the offline page was never cached', async () => {
    const ctx = load();
    ctx.networkFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const event = fetchEvent('/dashboard', { mode: 'navigate' });

    ctx.handlers.fetch(event);

    expect((await answered(event)).type).toBe('error');
  });
});

describe('static assets', () => {
  it('fetches an asset once, then serves it from the cache', async () => {
    const ctx = load();
    ctx.networkFetch.mockResolvedValue(basic('console.log(1)'));

    const first = fetchEvent('/_next/static/chunks/app-abc123.js');
    ctx.handlers.fetch(first);
    expect(await (await answered(first)).text()).toBe('console.log(1)');
    expect(cachedPaths(ctx.caches)).toContain('/_next/static/chunks/app-abc123.js');

    const second = fetchEvent('/_next/static/chunks/app-abc123.js');
    ctx.handlers.fetch(second);
    expect(await (await answered(second)).text()).toBe('console.log(1)');
    expect(ctx.networkFetch).toHaveBeenCalledTimes(1);
  });

  it.each(['/icons/icon-192.png', '/icon.svg'])('also caches %s', async (url) => {
    const ctx = load();
    ctx.networkFetch.mockResolvedValue(basic('img'));
    const event = fetchEvent(url);
    ctx.handlers.fetch(event);
    await answered(event);
    expect(cachedPaths(ctx.caches)).toContain(url);
  });

  it('does not cache failed responses', async () => {
    const ctx = load();
    ctx.networkFetch.mockResolvedValue(basic('nope', 404));
    const event = fetchEvent('/_next/static/chunks/missing.js');
    ctx.handlers.fetch(event);
    expect((await answered(event)).status).toBe(404);
    expect(cachedPaths(ctx.caches)).not.toContain('/_next/static/chunks/missing.js');
  });

  it('does not cache opaque or cross-origin-style responses', async () => {
    const ctx = load();
    const opaque = new Response('x');
    Object.defineProperty(opaque, 'type', { value: 'opaque' });
    ctx.networkFetch.mockResolvedValue(opaque);
    const event = fetchEvent('/_next/static/chunks/x.js');
    ctx.handlers.fetch(event);
    await answered(event);
    expect(cachedPaths(ctx.caches)).not.toContain('/_next/static/chunks/x.js');
  });

  it('caps the cache so old releases cannot pile up forever', async () => {
    const ctx = load();
    ctx.networkFetch.mockImplementation(async () => basic('chunk'));

    for (let i = 0; i < 160; i += 1) {
      const event = fetchEvent(`/_next/static/chunks/c-${i}.js`);
      ctx.handlers.fetch(event);
      await answered(event);
    }

    const paths = cachedPaths(ctx.caches);
    expect(paths.length).toBe(150);
    expect(paths).not.toContain('/_next/static/chunks/c-0.js'); // oldest evicted
    expect(paths).toContain('/_next/static/chunks/c-159.js'); // newest kept
  });
});
