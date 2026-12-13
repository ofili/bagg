import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DetailHeader } from '@/components/ui/DetailHeader';

function renderHeader(overrides: Record<string, unknown> = {}) {
  return render(
    <DetailHeader
      backHref="/invoices"
      backLabel="Invoices"
      eyebrow="Invoice"
      title="INV-0001"
      primaryAction={{ label: 'Send invoice', onClick: vi.fn() }}
      secondaryAction={{ label: 'Copy link', onClick: vi.fn() }}
      menuLabel="invoice"
      menuGroups={[
        {
          label: 'Manage',
          actions: [{ label: 'Recall invoice', onClick: vi.fn() }],
        },
      ]}
      {...overrides}
    />,
  );
}

function openMenu() {
  fireEvent.click(
    screen.getAllByRole('button', { name: 'More invoice actions' })[0],
  );
}

describe('DetailHeader', () => {
  it('keeps one primary action, one secondary action and the rest in More', () => {
    renderHeader();

    expect(screen.getAllByRole('button', { name: 'Send invoice' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Copy link' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Recall invoice' })).toBeNull();

    openMenu();

    expect(screen.getByRole('button', { name: 'Recall invoice' })).toBeInTheDocument();
  });

  it('runs a menu action and closes the menu', () => {
    const recall = vi.fn();
    renderHeader({
      menuGroups: [
        {
          label: 'Manage',
          actions: [{ label: 'Recall invoice', onClick: recall }],
        },
      ],
    });

    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Recall invoice' }));

    expect(recall).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Recall invoice' })).toBeNull();
  });

  it('keeps the menu open when an action shows its feedback there', () => {
    const copy = vi.fn();
    renderHeader({
      menuGroups: [
        {
          label: 'Share',
          actions: [
            {
              label: 'Copy invoice link',
              onClick: copy,
              closeOnSelect: false,
            },
          ],
        },
      ],
    });

    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Copy invoice link' }));

    expect(copy).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Copy invoice link' })).toBeInTheDocument();
  });

  it('closes the menu with Escape', () => {
    renderHeader();

    openMenu();
    expect(screen.getByRole('button', { name: 'Recall invoice' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('button', { name: 'Recall invoice' })).toBeNull();
  });

  it('shows no overflow control when there is nothing to hide', () => {
    renderHeader({ menuGroups: [] });

    expect(
      screen.queryAllByRole('button', { name: 'More invoice actions' }),
    ).toHaveLength(0);
  });

  it('hides the back link and desktop actions when printing', () => {
    renderHeader();

    expect(
      screen.getByRole('link', { name: 'Back to Invoices' }).className,
    ).toContain('print:hidden');

    const desktopAction = screen.getAllByRole('button', {
      name: 'Send invoice',
    })[0];
    expect(desktopAction.parentElement?.className).toContain('print:hidden');
  });

  it('uses the shorter phone label in the phone action bar', () => {
    renderHeader({
      primaryAction: {
        label: 'Create next invoice now',
        phoneLabel: 'Create now',
        onClick: vi.fn(),
      },
    });

    expect(
      screen.getByRole('button', { name: 'Create next invoice now' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create now' }),
    ).toBeInTheDocument();
  });

  it('keeps menu content mounted after it first opens', () => {
    let mounts = 0;

    function Probe() {
      useEffect(() => {
        mounts += 1;
      }, []);

      return <p>PDF status</p>;
    }

    renderHeader({
      menuGroups: [{ label: 'Document', content: <Probe /> }],
    });

    expect(mounts).toBe(0);

    openMenu();
    expect(mounts).toBe(1);
    expect(screen.getByText('PDF status').closest('[hidden]')).toBeNull();

    // Closing hides it without unmounting, so reopening reuses its state.
    openMenu();
    expect(screen.getByText('PDF status').closest('[hidden]')).not.toBeNull();

    openMenu();
    expect(mounts).toBe(1);
    expect(screen.getByText('PDF status').closest('[hidden]')).toBeNull();
  });
});
