import fs from 'node:fs';
import path from 'node:path';

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FeatureSubnav } from '@/components/marketing/feature-sub-nav';
import sitemap from '@/app/sitemap';

const SRC = path.resolve(__dirname, '../../src');

describe('feature pages are registered everywhere they should be', () => {
  const featureDirs = fs
    .readdirSync(path.join(SRC, 'app/(marketing)/features'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(SRC, 'app/(marketing)/features', entry.name, 'page.tsx')))
    .map((entry) => `/features/${entry.name}`);

  it('finds the feature pages on disk', () => {
    expect(featureDirs).toEqual(expect.arrayContaining(['/features/invoicing', '/features/quotes', '/features/payments', '/features/receipts', '/features/engagements']));
  });

  it('has every feature page in the feature navigation', () => {
    render(<FeatureSubnav currentPath="/features" />);
    const nav = screen.getByRole('navigation', { name: 'Feature pages' });
    const linked = within(nav).getAllByRole('link').map((a) => a.getAttribute('href'));

    for (const page of featureDirs) expect(linked, page).toContain(page);
  });

  it('has every feature page in the sitemap, so search engines can find it', () => {
    const urls = sitemap().map((entry) => new URL(entry.url).pathname);

    for (const page of ['/features', ...featureDirs]) expect(urls, page).toContain(page);
  });

  it('lists each page in the sitemap only once', () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe('grape stays on engagement pages (DESIGN.md 4.1)', () => {
  function filesUnder(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? filesUnder(full) : /\.(tsx|ts)$/.test(entry.name) ? [full] : [];
    });
  }

  it('is used on the marketing site only by the Engagements page and its entry on the overview', () => {
    const marketingFiles = [
      ...filesUnder(path.join(SRC, 'app/(marketing)')),
      ...filesUnder(path.join(SRC, 'components/marketing')),
    ];

    const usingGrape = marketingFiles
      .filter((file) => /\bgrape\b|grape-ink|grape-tint|on-grape/.test(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')))
      .map((file) => path.relative(SRC, file).replaceAll('\\', '/'));

    expect(usingGrape.sort()).toEqual(['app/(marketing)/features/engagements/page.tsx', 'app/(marketing)/features/page.tsx']);
  });
});
