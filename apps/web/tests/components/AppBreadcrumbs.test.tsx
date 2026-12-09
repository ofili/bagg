import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppBreadcrumbs } from '@/components/navigation/AppBreadcrumbs';
import { BreadcrumbProvider } from '@/components/navigation/BreadcrumbContext';

import { navState, resetNavigation } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

function renderAt(pathname: string) {
  navState.pathname = pathname;
  return render(
    <BreadcrumbProvider>
      <AppBreadcrumbs />
    </BreadcrumbProvider>,
  );
}

describe('AppBreadcrumbs', () => {
  beforeEach(() => resetNavigation());

  it.each(['/dashboard', '/invoices', '/invoices/inv-1', '/invoices/new', '/quotes/q-1', '/settings/payments'])(
    'stays out of the way on the shallow page %s',
    (path) => {
      renderAt(path);
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    },
  );

  it('shows the trail from three levels down', () => {
    renderAt('/clients/contacts/new');

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' });
    const items = Array.from(trail.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual(['Home', 'Clients', 'Contacts', 'Add contact']);
    expect(screen.getByText('Add contact').getAttribute('aria-current')).toBe('page');
  });

  it('is hidden on phones, where the back link does the job', () => {
    renderAt('/clients/contacts/new');

    const classes = screen.getByRole('navigation', { name: 'Breadcrumb' }).className;
    expect(classes).toMatch(/(^|\s)hidden(\s|$)/);
    expect(classes).toContain('sm:block');
  });
});
