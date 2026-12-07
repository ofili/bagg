import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import FeaturesPage from '@/app/(marketing)/features/page';
import EngagementsFeaturePage, { metadata } from '@/app/(marketing)/features/engagements/page';

const text = () => document.body.textContent ?? '';

describe('Engagements feature page', () => {
  it('says what Engagements is for, in the site\'s voice', () => {
    render(<EngagementsFeaturePage />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('See what each job really earns.');
    expect(screen.getByRole('heading', { name: 'It starts when they say yes.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Log every cost where it happened.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Agree the limits before you spend.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /See what.s left after the costs\./ })).toBeInTheDocument();
  });

  it('leads people to sign up, and to the quotes page it builds on', () => {
    render(<EngagementsFeaturePage />);

    const signUps = screen.getAllByRole('link', { name: /Start free/ });
    expect(signUps.length).toBeGreaterThanOrEqual(2);
    for (const link of signUps) expect(link).toHaveAttribute('href', '/signup');

    expect(screen.getByRole('link', { name: /See quotes/ })).toHaveAttribute('href', '/features/quotes');
  });

  it('shows itself as the current page in the feature navigation', () => {
    render(<EngagementsFeaturePage />);

    const nav = screen.getByRole('navigation', { name: 'Feature pages' });
    const current = within(nav).getByRole('link', { name: 'Engagements' });

    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveAttribute('href', '/features/engagements');
    expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page')).toHaveLength(1);
  });

  it('describes margin the way the product works: only confirmed payments count', () => {
    render(<EngagementsFeaturePage />);

    expect(text()).toContain('only confirmed payments count.');
    expect(text()).toContain("payments you've confirmed");
  });

  it('does not promise anything Bagg cannot do yet', () => {
    render(<EngagementsFeaturePage />);
    const copy = text().toLowerCase();

    // Planned, not built. If one of these ships, remove it from this list.
    for (const unbuilt of [
      'deliverable',
      'retainer',
      'milestone',
      'file release',
      'release the files',
      'approve the design',
      'e-sign',
      'contract',
      'ai ',
    ]) {
      expect(copy, unbuilt).not.toContain(unbuilt);
    }
  });

  it('has a title and description for search, and its own address', () => {
    expect(String(metadata.title)).toContain('Job Costs');
    expect(String(metadata.description)).toContain('engagement');
    expect(metadata.alternates?.canonical ?? '').toContain('/features/engagements');
  });

  it('uses grape for the engagement marks, with white text on the fills', () => {
    const { container } = render(<EngagementsFeaturePage />);

    const fills = container.querySelectorAll('.bg-grape');
    expect(fills.length).toBeGreaterThan(2);

    for (const fill of fills) {
      // Every grape fill is paired with on-grape text (white), never ink.
      expect(fill.className, fill.className).toMatch(/text-on-grape|border-ink/);
      expect(fill.className).not.toMatch(/\btext-ink\b/);
    }
  });
});

describe('Features overview', () => {
  it('points to the Engagements page', () => {
    render(<FeaturesPage />);

    expect(screen.getByRole('heading', { name: 'Know what each job really earns.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /See engagements/ })).toHaveAttribute('href', '/features/engagements');
  });

  it('lists Engagements in the feature navigation', () => {
    render(<FeaturesPage />);

    const nav = screen.getByRole('navigation', { name: 'Feature pages' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual([
      'Overview',
      'Invoicing',
      'Quotes',
      'Payments',
      'Receipts',
      'Engagements',
    ]);
  });
});
