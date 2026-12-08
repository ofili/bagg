import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CreateMenu } from '@/components/navigation/CreateMenu';

// jsdom cannot follow client navigation; keep the anchor semantics and let the
// menu's own click handler run.
vi.mock('next/link', () => ({
  default: ({
    children,
    onClick,
    ...props
  }: React.ComponentProps<'a'>) => (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Create new' }));
  return screen.getByRole('menu', { name: 'Create new' });
}

describe('Create new menu', () => {
  it('starts closed and offers invoice, quote, recurring and client', () => {
    render(<CreateMenu />);

    const trigger = screen.getByRole('button', { name: 'Create new' });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    const menu = openMenu();

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => [item.textContent, item.getAttribute('href')]),
    ).toEqual([
      ['New invoice', '/invoices/new'],
      ['New quote', '/quotes/new'],
      ['New recurring schedule', '/recurring-invoices/new'],
      ['Add client', '/clients/new'],
    ]);
  });

  it('moves focus through the menu and closes on Escape, back to the trigger', () => {
    render(<CreateMenu />);

    const trigger = screen.getByRole('button', { name: 'Create new' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });

    const menu = screen.getByRole('menu', { name: 'Create new' });
    const items = within(menu).getAllByRole('menuitem');

    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();

    fireEvent.keyDown(items[1], { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes once a destination is chosen, or when the press lands outside', () => {
    render(<CreateMenu />);

    let menu = openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New invoice' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    menu = openMenu();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps an accessible name when the sidebar is collapsed to an icon', () => {
    render(<CreateMenu collapsed />);

    const trigger = screen.getByRole('button', { name: 'Create new' });

    expect(trigger).toHaveAttribute('title', 'Create new');
    expect(trigger).not.toHaveTextContent('Create new');
  });
});
