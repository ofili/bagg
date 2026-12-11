import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DataTable, type ColumnDef } from '@/components/ui/DataTable';

import { resetNavigation, router } from '../helpers/navigation';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

type Row = { id: string; number: string; amount: string };

const ROWS: Row[] = [
  { id: 'a', number: 'INV-1', amount: '₦100' },
  { id: 'b', number: 'INV-2', amount: '₦200' },
];

const COLUMNS: ColumnDef<Row>[] = [
  { key: 'number', header: 'Number', sortable: true, render: (row) => row.number },
  { key: 'amount', header: 'Amount', align: 'right', render: (row) => row.amount },
  {
    key: 'actions',
    header: 'Actions',
    render: (row) => <button type="button">Remind {row.number}</button>,
  },
];

function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    <DataTable<Row>
      columns={COLUMNS}
      rows={ROWS}
      getRowKey={(row) => row.id}
      renderMobileCard={(row) => <span>card {row.number}</span>}
      caption="Invoices"
      {...props}
    />,
  );
}

const table = () => screen.getByRole('table', { name: 'Invoices' });

describe('DataTable', () => {
  beforeEach(() => resetNavigation());

  it('renders a row per record in the table and a card per record for phones', () => {
    renderTable();

    expect(within(table()).getAllByRole('row')).toHaveLength(3); // header + 2
    expect(screen.getByText('card INV-1')).toBeInTheDocument();
    expect(screen.getByText('card INV-2')).toBeInTheDocument();
  });

  it('shows a loading state instead of stale or partial rows', () => {
    const renderMobileCard = vi.fn(() => <span />);
    renderTable({ loading: true, renderMobileCard });

    expect(screen.queryByRole('table', { name: 'Invoices' })).not.toBeInTheDocument();
    expect(renderMobileCard).not.toHaveBeenCalled();
  });

  it('shows an error state in place of the table', () => {
    renderTable({ errorState: <p>Could not load invoices</p> });

    expect(screen.getByText('Could not load invoices')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows a custom empty state, or a plain default', () => {
    const { unmount } = renderTable({ rows: [], emptyState: <p>No invoices yet</p> });
    expect(screen.getByText('No invoices yet')).toBeInTheDocument();
    unmount();

    renderTable({ rows: [] });
    expect(screen.getByText('No records to display.')).toBeInTheDocument();
  });

  describe('sorting', () => {
    it('only offers sorting on sortable columns, and only when a handler is given', () => {
      renderTable({ onSort: vi.fn() });
      expect(within(table()).getByRole('button', { name: 'Sort by Number' })).toBeInTheDocument();
      expect(within(table()).queryByRole('button', { name: /Sort by Amount/ })).not.toBeInTheDocument();
    });

    it('offers no sort buttons at all without a handler', () => {
      renderTable();
      expect(within(table()).queryByRole('button', { name: /Sort by/ })).not.toBeInTheDocument();
    });

    it('reports which column was chosen', () => {
      const onSort = vi.fn();
      renderTable({ onSort });

      fireEvent.click(within(table()).getByRole('button', { name: 'Sort by Number' }));
      expect(onSort).toHaveBeenCalledWith('number');
    });

    it('tells assistive technology the current sort direction', () => {
      const { unmount } = renderTable({ onSort: vi.fn(), sortBy: 'number', sortOrder: 'asc' });
      const header = within(table()).getByRole('columnheader', { name: /Number/ });
      expect(header).toHaveAttribute('aria-sort', 'ascending');
      expect(within(header).getByRole('button')).toHaveAccessibleName('Sort by Number, currently ascending');
      unmount();

      renderTable({ onSort: vi.fn(), sortBy: 'number', sortOrder: 'desc' });
      expect(within(table()).getByRole('columnheader', { name: /Number/ })).toHaveAttribute('aria-sort', 'descending');
    });

    it('marks unsorted sortable columns as "none" and plain columns as having no sort', () => {
      renderTable({ onSort: vi.fn(), sortBy: 'amount', sortOrder: 'asc' });

      expect(within(table()).getByRole('columnheader', { name: /Number/ })).toHaveAttribute('aria-sort', 'none');
      expect(within(table()).getByRole('columnheader', { name: 'Amount' })).not.toHaveAttribute('aria-sort');
    });
  });

  describe('opening a row', () => {
    const firstRow = () => within(table()).getAllByRole('row')[1];

    it('is not clickable unless asked to be', () => {
      renderTable();
      expect(firstRow()).not.toHaveAttribute('tabindex');
    });

    it('calls onRowClick when the row is clicked', () => {
      const onRowClick = vi.fn();
      renderTable({ onRowClick });

      fireEvent.click(firstRow());
      expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);
    });

    it('goes to the row link', () => {
      renderTable({ getRowHref: (row) => `/invoices/${row.id}` });

      fireEvent.click(firstRow());
      expect(router.push).toHaveBeenCalledWith('/invoices/a');
    });

    it('opens in a new tab with Ctrl/Cmd+click or middle-click, safely', () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      renderTable({ getRowHref: (row) => `/invoices/${row.id}` });

      fireEvent.click(firstRow(), { ctrlKey: true });
      fireEvent.click(firstRow(), { metaKey: true });
      fireEvent(firstRow(), new MouseEvent('auxclick', { bubbles: true, button: 1 }));

      expect(open).toHaveBeenCalledTimes(3);
      expect(open).toHaveBeenCalledWith('/invoices/a', '_blank', 'noopener,noreferrer');
      expect(router.push).not.toHaveBeenCalled();
    });

    it('works from the keyboard with Enter and Space, and is reachable by Tab', () => {
      const onRowClick = vi.fn();
      renderTable({ onRowClick });

      expect(firstRow()).toHaveAttribute('tabindex', '0');
      fireEvent.keyDown(firstRow(), { key: 'Enter' });
      fireEvent.keyDown(firstRow(), { key: ' ' });
      fireEvent.keyDown(firstRow(), { key: 'a' });

      expect(onRowClick).toHaveBeenCalledTimes(2);
    });

    it('leaves buttons inside a row alone: "Remind" must not also open the invoice', () => {
      const onRowClick = vi.fn();
      renderTable({ onRowClick });

      const remind = within(firstRow()).getByRole('button', { name: 'Remind INV-1' });
      fireEvent.click(remind);
      fireEvent.keyDown(remind, { key: 'Enter' });

      expect(onRowClick).not.toHaveBeenCalled();
    });

    it('labels clickable rows for screen readers', () => {
      renderTable({ onRowClick: vi.fn() });
      expect(firstRow()).toHaveAccessibleName('Open record');
    });

    it('lets a page name each row so rows can be told apart', () => {
      renderTable({ onRowClick: vi.fn(), rowLabel: (row) => `Open ${row.number}` });
      expect(firstRow()).toHaveAccessibleName('Open INV-1');
    });
  });

  describe('a real link in the naming column', () => {
    const linked: ColumnDef<Row>[] = [{ ...COLUMNS[0], linkToRow: true }, COLUMNS[1]];

    it('is a link to the record, so it can be opened in a new tab or copied', () => {
      renderTable({ columns: linked, getRowHref: (row) => `/invoices/${row.id}` });

      const link = within(table()).getByRole('link', { name: 'INV-1' });
      expect(link.getAttribute('href')).toBe('/invoices/a');
    });

    it('leaves the click to the link instead of also pushing the route', () => {
      renderTable({ columns: linked, getRowHref: (row) => `/invoices/${row.id}` });

      fireEvent.click(within(table()).getByRole('link', { name: 'INV-1' }));
      expect(router.push).not.toHaveBeenCalled();
    });

    it('does nothing unless the column asks for it and the row has a link', () => {
      const { unmount } = renderTable({ getRowHref: (row) => `/invoices/${row.id}` });
      expect(within(table()).queryByRole('link')).toBeNull();
      unmount();

      renderTable({ columns: linked });
      expect(within(table()).queryByRole('link')).toBeNull();
    });
  });
});
