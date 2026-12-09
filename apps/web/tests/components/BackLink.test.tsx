import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BackLink } from '@/components/navigation/BackLink';

describe('BackLink', () => {
  it('names its parent with a noun and announces where it goes', () => {
    render(<BackLink href="/invoices" label="Invoices" />);

    const link = screen.getByRole('link', { name: 'Back to Invoices' });
    expect(link.getAttribute('href')).toBe('/invoices');
    // The arrow says "back", so the visible text is just the parent's name.
    expect(link.textContent).toBe('Invoices');
  });

  it('is a touch target tall enough to tap but never full width', () => {
    render(<BackLink href="/clients" label="Clients" />);

    const classes = screen.getByRole('link').className;
    expect(classes).toContain('min-h-11');
    expect(classes).toContain('inline-flex');
    expect(classes).not.toMatch(/(^|\s)(w-full|flex-1)(\s|$)/);
  });

  it('is a quiet link, not a bordered button', () => {
    render(<BackLink href="/quotes" label="Quotes" />);

    expect(screen.getByRole('link').className).not.toMatch(/\bborder\b|border-brut|shadow/);
  });

  it('truncates a long parent name instead of wrapping', () => {
    render(<BackLink href="/engagements/1" label="Annual brand identity refresh for a very long named client" />);

    expect(screen.getByText(/Annual brand identity/).className).toContain('truncate');
  });
});
