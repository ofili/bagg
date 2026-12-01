// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const PUBLIC = path.join(WEB, 'public');
const APP = path.join(WEB, 'src/app');

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.json'), 'utf8')) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
  shortcuts: { name: string; url: string; icons?: ManifestIcon[] }[];
};

/** Width and height from a PNG header, so the test needs no image library. */
function pngSize(file: string) {
  const bytes = fs.readFileSync(file);
  expect(bytes.subarray(0, 8).toString('hex'), `${file} is a PNG`).toBe('89504e470d0a1a0a');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const pageExists = (route: string) => {
  const dir = path.join(APP, '(app)', ...route.split('/').filter(Boolean));
  return fs.existsSync(path.join(dir, 'page.tsx'));
};

describe('web app manifest', () => {
  it('is installable: name, scope, standalone display and colours', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.display).toBe('standalone');
    expect(manifest.scope).toBe('/');
    expect(manifest.start_url.startsWith('/')).toBe(true);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('starts on a page that exists', () => {
    expect(pageExists(manifest.start_url), manifest.start_url).toBe(true);
  });

  it('declares 192 and 512 icons and a separate maskable icon', () => {
    const png = manifest.icons.filter((icon) => icon.type === 'image/png');
    const any = png.filter((icon) => (icon.purpose ?? 'any') === 'any').map((icon) => icon.sizes);
    const maskable = png.filter((icon) => icon.purpose === 'maskable').map((icon) => icon.sizes);

    expect(any).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(maskable).toContain('512x512');
  });

  it('never combines "any" and "maskable" on one icon (Android would crop the artwork)', () => {
    for (const icon of manifest.icons) {
      expect(icon.purpose ?? 'any', icon.src).not.toMatch(/any\s+maskable|maskable\s+any/);
    }
  });

  it('points every PNG icon at a real file of the declared size', () => {
    for (const icon of manifest.icons.filter((i) => i.type === 'image/png')) {
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(pngSize(path.join(PUBLIC, icon.src)), icon.src).toEqual({ width: w, height: h });
    }
  });

  it('has an Apple touch icon of 180x180', () => {
    expect(pngSize(path.join(PUBLIC, 'icons/apple-touch-icon.png'))).toEqual({ width: 180, height: 180 });
  });

  it('offers shortcuts that open real, signed-in pages', () => {
    expect(manifest.shortcuts.length).toBeGreaterThan(0);

    for (const shortcut of manifest.shortcuts) {
      expect(pageExists(shortcut.url), `${shortcut.name} -> ${shortcut.url}`).toBe(true);
    }
  });
});

describe('service worker files', () => {
  const sw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');

  it('precaches only files that exist', () => {
    const list = /const PRECACHE = \[([^\]]+)\]/.exec(sw)?.[1] ?? '';
    const urls = [...list.matchAll(/'([^']+)'|OFFLINE_URL/g)].map((m) => m[1] ?? '/offline.html');

    expect(urls.length).toBeGreaterThanOrEqual(3);

    for (const url of urls) {
      const inPublic = fs.existsSync(path.join(PUBLIC, url));
      const inApp = fs.existsSync(path.join(APP, url)); // /icon.svg is served from src/app
      expect(inPublic || inApp, url).toBe(true);
    }
  });

  it('offline page works with no network: no external files at all', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'offline.html'), 'utf8');

    expect(html).not.toMatch(/(?:src|href)=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+stylesheet/i);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).toContain('id="retry"');
    expect(html).toContain('<html lang="en">');
  });

  it('is served with headers that stop a stale worker getting stuck', () => {
    const config = fs.readFileSync(path.join(WEB, 'next.config.ts'), 'utf8');
    expect(config).toMatch(/source:\s*"\/sw\.js"[\s\S]*?no-cache, no-store, must-revalidate/);
    expect(config).toContain('Service-Worker-Allowed');
  });
});
