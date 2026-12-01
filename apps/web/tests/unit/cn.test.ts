import { describe, expect, it } from 'vitest';

import { cn } from '@/lib/cn';

describe('cn', () => {
  it('joins truthy values and ignores the rest', () => {
    expect(cn('a', false && 'b', null, undefined, 'c')).toBe('a c');
    expect(cn(['a', { b: true, c: false }])).toBe('a b');
  });

  it('lets the later conflicting utility win', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
  });

  /*
   * Without the registered custom scales, tailwind-merge reads `border-brut`
   * as a colour and drops it when `border-ink` follows, which silently
   * removes every neo-brutalist border. See the comment in lib/cn.ts.
   */
  it('keeps the brutalist border width AND colour', () => {
    expect(cn('border-brut', 'border-ink')).toBe('border-brut border-ink');
    expect(cn('border-brut-thin', 'border-line')).toBe('border-brut-thin border-line');
  });

  it('keeps type size and colour independent', () => {
    expect(cn('text-body', 'text-text-soft')).toBe('text-body text-text-soft');
    expect(cn('text-title', 'text-ink')).toBe('text-title text-ink');
  });

  it('keeps shadow elevation and still resolves real conflicts', () => {
    expect(cn('shadow-brut', 'shadow-brut-sm')).toBe('shadow-brut-sm');
    expect(cn('rounded-card', 'rounded-btn')).toBe('rounded-btn');
  });
});
