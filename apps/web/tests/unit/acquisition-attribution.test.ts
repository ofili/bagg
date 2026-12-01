import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureFirstTouchAttribution, readFirstTouchAttribution } from '@/lib/acquisition-attribution';

function visit(path: string, referrer = '') {
  window.history.replaceState({}, '', path);
  Object.defineProperty(document, 'referrer', { value: referrer, configurable: true });
}

describe('first-touch attribution', () => {
  beforeEach(() => visit('/'));
  afterEach(() => visit('/'));

  it('records campaign parameters, the referrer and the landing page', () => {
    visit('/start?utm_source=x&utm_medium=paid&utm_campaign=nov&utm_content=a&utm_term=invoice&referral_code=ADA10', 'https://x.com/');

    captureFirstTouchAttribution();

    expect(readFirstTouchAttribution()).toEqual({
      source: 'x',
      medium: 'paid',
      campaign: 'nov',
      content: 'a',
      term: 'invoice',
      referral_code: 'ADA10',
      referrer: 'https://x.com/',
      landing_path: '/start?utm_source=x&utm_medium=paid&utm_campaign=nov&utm_content=a&utm_term=invoice&referral_code=ADA10',
    });
  });

  it('keeps the FIRST touch: a later page view never overwrites it', () => {
    visit('/start?utm_source=first');
    captureFirstTouchAttribution();

    visit('/pricing?utm_source=second');
    captureFirstTouchAttribution();

    expect(readFirstTouchAttribution()?.source).toBe('first');
  });

  it('still records the landing page for a visitor with no campaign parameters', () => {
    visit('/pricing');
    captureFirstTouchAttribution();
    expect(readFirstTouchAttribution()).toEqual({ landing_path: '/pricing' });
  });

  it('trims values, skips blanks and caps length so a crafted link cannot bloat storage', () => {
    visit(`/start?utm_source=%20%20x%20%20&utm_medium=&utm_campaign=${'a'.repeat(900)}`);
    captureFirstTouchAttribution();

    const stored = readFirstTouchAttribution();
    expect(stored?.source).toBe('x');
    expect(stored).not.toHaveProperty('medium');
    expect(stored?.campaign).toHaveLength(500);
  });

  it('never blocks sign-in when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });

    expect(() => captureFirstTouchAttribution()).not.toThrow();
    expect(readFirstTouchAttribution()).toBeNull();
  });

  it('ignores a corrupted stored value', () => {
    window.sessionStorage.setItem('bagg:first-touch-attribution', '{not json');
    expect(readFirstTouchAttribution()).toBeNull();
  });
});
