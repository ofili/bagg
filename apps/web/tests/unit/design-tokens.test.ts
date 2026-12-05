// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/*
 * The colour system is a contract: DESIGN.md promises contrast ratios and
 * lists exact values, and the components rely on both. These tests read the
 * real files (globals.css, tailwind.config.ts, DESIGN.md), so a token that is
 * changed, mistyped or documented wrongly fails here instead of in production.
 */

const WEB = path.resolve(__dirname, '../..');
const css = fs.readFileSync(path.join(WEB, 'src/app/globals.css'), 'utf8');
const tailwind = fs.readFileSync(path.join(WEB, 'tailwind.config.ts'), 'utf8');
const design = fs.readFileSync(path.resolve(WEB, '../../DESIGN.md'), 'utf8');

type Tokens = Record<string, string>;

function block(selector: string): string {
  const match = new RegExp(`${selector.replace(/[[\]'.]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css);
  return match?.[1] ?? '';
}

const hexTokens = (source: string): Tokens =>
  Object.fromEntries(
    [...source.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2].toLowerCase()]),
  );

const ROOT = hexTokens(block(':root'));

/** What each layer really renders. Marketing and auth force the light layer. */
const THEMES: Record<string, Tokens> = {
  'app, light': ROOT,
  'marketing and auth (forced light)': { ...ROOT, ...hexTokens(block("[data-theme='light']")) },
  'app, dark': { ...ROOT, ...hexTokens(block("[data-theme='dark']")) },
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe('the contrast promised by DESIGN.md (4.5:1 for text)', () => {
  const TEXT_PAIRS: [string, string][] = [
    ['text', 'bg'],
    ['text', 'surface'],
    ['text-soft', 'bg'],
    ['text-soft', 'surface'],
    ['text-muted', 'bg'],
    ['text-muted', 'surface'],
    ['text-muted', 'surface-tint'],
    ['link', 'bg'],
    ['link', 'surface'],
    ['on-mango', 'bagg-mango'],
    ['on-pink', 'bagg-pink'],
    ['on-sun', 'bagg-sun'],
    ['on-leaf', 'bagg-leaf'],
    ['on-danger', 'danger'],
    ['on-grape', 'bagg-grape'],
    ['grape-ink', 'bg'],
    ['grape-ink', 'surface'],
    ['grape-ink', 'grape-tint'],
    ['status-paid-fg', 'status-paid-bg'],
    ['status-due-fg', 'status-due-bg'],
    ['status-late-fg', 'status-late-bg'],
    ['status-draft-fg', 'status-draft-bg'],
    ['status-pending-fg', 'status-pending-bg'],
    ['status-void-fg', 'status-void-bg'],
  ];

  for (const [theme, tokens] of Object.entries(THEMES)) {
    describe(theme, () => {
      it.each(TEXT_PAIRS)('%s on %s', (foreground, background) => {
        expect(tokens[foreground], `--${foreground} is defined`).toBeDefined();
        expect(tokens[background], `--${background} is defined`).toBeDefined();
        expect(contrast(tokens[foreground], tokens[background])).toBeGreaterThanOrEqual(4.5);
      });
    });
  }
});

describe('grape (the Engagements colour)', () => {
  it('is visible as a shape against the page (3:1) in every theme', () => {
    for (const [theme, tokens] of Object.entries(THEMES)) {
      expect(contrast(tokens['bagg-grape'], tokens.bg), theme).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the same fill in light and dark, like the other brand colours', () => {
    expect(THEMES['app, dark']['bagg-grape']).toBe(THEMES['app, light']['bagg-grape']);
  });

  it('stays clearly apart from the blue used for "pending", so the two are never confused', () => {
    for (const [theme, tokens] of Object.entries(THEMES)) {
      const gap = Math.abs(hue(tokens['bagg-grape']) - hue(tokens['status-pending-fg']));
      expect(Math.min(gap, 360 - gap), theme).toBeGreaterThanOrEqual(40);
    }
  });

  it('gets a lighter ink and a deeper tint in dark mode', () => {
    const light = THEMES['app, light'];
    const dark = THEMES['app, dark'];

    expect(luminance(dark['grape-ink'])).toBeGreaterThan(luminance(light['grape-ink']));
    expect(luminance(dark['grape-tint'])).toBeLessThan(luminance(light['grape-tint']));
  });
});

describe('wiring', () => {
  it('every colour Tailwind points at is defined in the stylesheet', () => {
    const everything = new Set(
      [...css.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]),
    );
    // Only the colour map. Font variables come from next/font at runtime.
    const colours = tailwind.slice(tailwind.indexOf('colors: {'), tailwind.indexOf('borderRadius'));
    const used = [...colours.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]);

    expect(used.length).toBeGreaterThan(40);
    expect(used.filter((name) => !everything.has(name))).toEqual([]);
  });

  it('exposes the grape utilities used by components', () => {
    for (const name of ['grape', 'on-grape', 'grape-ink', 'grape-tint']) {
      expect(tailwind, name).toMatch(new RegExp(`['"]?${name}['"]?:\\s*'var\\(--`));
    }
  });
});

describe('DESIGN.md matches the stylesheet', () => {
  const section = (from: string, to: string) => design.slice(design.indexOf(from), design.indexOf(to));

  // Names in the document that differ from the CSS variable names.
  const alias: Record<string, string> = {
    mango: 'bagg-mango',
    pink: 'bagg-pink',
    sun: 'bagg-sun',
    leaf: 'bagg-leaf',
    grape: 'bagg-grape',
    cream: 'bg',
    line: 'border',
    'line-subtle': 'border-subtle',
  };

  it('lists every light-mode colour with the value the app really uses', () => {
    const text = section('4.1 Brand palette', '4.4 Status colours');
    const rows = [...text.matchAll(/^([a-z-]+)\s*\|\s*"(#[0-9A-Fa-f]{6})"/gm)];

    expect(rows.length).toBeGreaterThanOrEqual(20);

    const wrong = rows
      .map(([, name, value]) => ({ name, value: value.toLowerCase(), actual: ROOT[alias[name] ?? name] }))
      .filter((row) => row.actual !== undefined && row.actual !== row.value);

    expect(wrong).toEqual([]);
  });

  it('documents grape and its text colours', () => {
    for (const name of ['grape', 'grape-ink', 'grape-tint', 'on-grape']) {
      expect(design, name).toMatch(new RegExp(`^${name}\\s*\\|`, 'm'));
    }
  });

  it('lists every dark-mode colour with the value the app really uses', () => {
    const text = section('4.5 Dark mode', '4.6 Contrast');
    const rows = [...text.matchAll(/^([a-z-]+)\s*\|\s*"(#[0-9A-Fa-f]{6})"\s*\|\s*"(#[0-9A-Fa-f]{6})"/gm)];

    expect(rows.length).toBeGreaterThanOrEqual(12);

    const dark = THEMES['app, dark'];
    const wrong = rows
      .map(([, name, , value]) => ({ name, value: value.toLowerCase(), actual: dark[alias[name] ?? name] }))
      .filter((row) => row.actual !== undefined && row.actual !== row.value);

    expect(wrong).toEqual([]);
  });
});
