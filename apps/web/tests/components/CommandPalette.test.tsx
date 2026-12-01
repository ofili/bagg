import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandPaletteProvider, SearchButton } from '@/components/search/CommandPalette';

import { json, mockFetch } from '../helpers/fetch';
import { resetNavigation, router } from '../helpers/navigation';
import { createTestQueryClient, Providers } from '../helpers/render';

vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);

const INVOICE = { id: 'i1', invoice_number: 'INV-0042', client_name: 'Ada Ltd', currency: 'NGN', total_minor: 15_000_000 };
const QUOTE = { id: 'q1', quote_number: 'QUO-0007', client_name: 'Ada Ltd', currency: 'USD', net_payable_minor: 50_000 };
const CLIENT = { id: 'c1', name: 'Ada Ltd', email: 'ada@example.com' };

const ok = () =>
  mockFetch([
    { match: 'GET /api/invoices', respond: () => ({ items: [INVOICE] }) },
    { match: 'GET /api/quotes', respond: () => ({ items: [QUOTE] }) },
    { match: 'GET /api/clients', respond: () => [CLIENT] },
  ]);

function setup() {
  resetNavigation();
  render(
    <Providers client={createTestQueryClient()}>
      <CommandPaletteProvider>
        <SearchButton />
        <input aria-label="notes" />
      </CommandPaletteProvider>
    </Providers>,
  );
}

const dialog = () => document.querySelector('dialog') as HTMLDialogElement;
const isOpen = () => dialog().hasAttribute('open');
const input = () => screen.getByRole('combobox');
const labels = () => screen.getAllByRole('option').map((option) => option.textContent ?? '');

async function search(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.change(input(), { target: { value: text } });
}

describe('Command palette: opening', () => {
  beforeEach(() => setup());

  it('opens from the search button', () => {
    expect(isOpen()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(isOpen()).toBe(true);
  });

  it('toggles with Ctrl+K and Cmd+K', () => {
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(isOpen()).toBe(true);
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(isOpen()).toBe(false);
  });

  it('opens with "/" but never steals a "/" typed into a field', () => {
    screen.getByLabelText('notes').focus();
    fireEvent.keyDown(screen.getByLabelText('notes'), { key: '/' });
    expect(isOpen()).toBe(false);

    fireEvent.keyDown(document.body, { key: '/' });
    expect(isOpen()).toBe(true);
  });

  it('does not open for "/" combined with a modifier key', () => {
    fireEvent.keyDown(document.body, { key: '/', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: '/', altKey: true });
    expect(isOpen()).toBe(false);
  });

  it('closes when the backdrop is clicked and forgets what was typed', async () => {
    ok();
    await search('ada');
    fireEvent.click(dialog());
    expect(isOpen()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect((input() as HTMLInputElement).value).toBe('');
  });
});

describe('Command palette: shortcuts', () => {
  beforeEach(() => setup());

  it('starts with create and go-to actions, in that order', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    const groups = screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'));
    expect(groups).toEqual(['Create', 'Go to']);

    expect(labels()).toEqual(
      expect.arrayContaining([
        'New invoice',
        'New quote',
        'Add client',
        'Home',
        'Engagements',
        'Clients',
        'Invoices',
        'Quotes',
        'Receipts',
        'Recurring',
        'Settings',
      ]),
    );
  });

  it('filters shortcuts locally from the first character, with no network traffic', async () => {
    const fetchMock = ok();
    await search('q');
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));

    expect(labels()).toContain('New quote');
    expect(labels()).not.toContain('Home');
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('goes where a shortcut says', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(screen.getByRole('option', { name: /Engagements/ }));

    expect(router.push).toHaveBeenCalledWith('/engagements');
    expect(isOpen()).toBe(false);
  });
});

describe('Command palette: searching', () => {
  beforeEach(() => setup());

  it('looks up invoices, quotes and clients with the same search the lists use', async () => {
    const fetchMock = ok();
    await search('ada');

    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    const urls = fetchMock.calls.map((call) => call.url);
    expect(urls).toContain('/api/invoices?search=ada&per_page=5');
    expect(urls).toContain('/api/quotes?search=ada&per_page=5');
    expect(urls).toContain('/api/clients?q=ada');
  });

  it('shows each hit under its own heading with client and amount', async () => {
    ok();
    await search('ada');
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    const invoices = screen.getByRole('group', { name: 'Invoices' });
    expect(within(invoices).getByText('INV-0042')).toBeInTheDocument();
    expect(within(invoices).getByText('Ada Ltd · ₦150,000')).toBeInTheDocument();

    const quotes = screen.getByRole('group', { name: 'Quotes' });
    expect(within(quotes).getByText('Ada Ltd · $500.00')).toBeInTheDocument();

    expect(within(screen.getByRole('group', { name: 'Clients' })).getByText('ada@example.com')).toBeInTheDocument();
  });

  it('puts found documents before shortcuts', async () => {
    ok();
    await search('ada');
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    expect(labels()[0]).toContain('INV-0042');
  });

  it('opens the highlighted result with Enter, and moves with the arrow keys', async () => {
    ok();
    await search('ada');
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    expect(input()).toHaveAttribute('aria-activedescendant', 'palette-opt-0');
    fireEvent.keyDown(input(), { key: 'ArrowDown' }); // quote
    expect(input()).toHaveAttribute('aria-activedescendant', 'palette-opt-1');
    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(router.push).toHaveBeenCalledWith('/quotes/q1');
    expect(isOpen()).toBe(false);
  });

  it('wraps around at both ends', async () => {
    ok();
    await search('ada');
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    const last = labels().length - 1;
    expect(input()).toHaveAttribute('aria-activedescendant', `palette-opt-${last}`);

    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(input()).toHaveAttribute('aria-activedescendant', 'palette-opt-0');
  });

  it('opens an invoice, a quote or a client by clicking it', async () => {
    ok();
    await search('ada');
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('option', { name: /INV-0042/ }));
    expect(router.push).toHaveBeenLastCalledWith('/invoices/i1');

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(input(), { target: { value: 'ada' } });
    await waitFor(() => expect(screen.getByText('Ada Ltd', { selector: 'span.flex-1' })).toBeInTheDocument());
    fireEvent.click(screen.getByText('Ada Ltd', { selector: 'span.flex-1' }));
    expect(router.push).toHaveBeenLastCalledWith('/clients/c1');
  });

  it('does not search for a single character', async () => {
    const fetchMock = ok();
    await search('a');
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));
    expect(fetchMock.calls).toHaveLength(0);
  });

  it('waits for a pause in typing before searching', async () => {
    const fetchMock = ok();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    for (const text of ['ad', 'ada', 'ada ']) {
      fireEvent.change(input(), { target: { value: text } });
    }
    await waitFor(() => expect(fetchMock.calls.length).toBeGreaterThan(0));

    const searched = new Set(fetchMock.calls.map((call) => call.url));
    expect([...searched].every((url) => url.includes('search=ada') || url.includes('q=ada'))).toBe(true);
  });

  it('says so when nothing matches', async () => {
    resetNavigation();
    mockFetch([
      { match: 'GET /api/invoices', respond: () => ({ items: [] }) },
      { match: 'GET /api/quotes', respond: () => ({ items: [] }) },
      { match: 'GET /api/clients', respond: () => [] },
    ]);
    await search('zzzzqq');

    expect(await screen.findByText('Nothing matches “zzzzqq”.')).toBeInTheDocument();
  });

  it('is honest when search itself is down, but still offers shortcuts that match', async () => {
    mockFetch([
      { match: 'GET /api/invoices', respond: () => json({}, 500) },
      { match: 'GET /api/quotes', respond: () => json({}, 500) },
      { match: 'GET /api/clients', respond: () => json({}, 500) },
    ]);
    await search('inv');

    await waitFor(() => expect(labels()).toContain('Invoices'));
  });

  it('says search is unavailable when every lookup fails and no shortcut matches', async () => {
    mockFetch([
      { match: 'GET /api/invoices', respond: () => json({}, 500) },
      { match: 'GET /api/quotes', respond: () => json({}, 500) },
      { match: 'GET /api/clients', respond: () => json({}, 500) },
    ]);
    await search('zzzzqq');

    expect(await screen.findByText('Search is unavailable right now. Try again in a moment.')).toBeInTheDocument();
  });

  it('uses combobox and listbox semantics for screen readers', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(input()).toHaveAttribute('aria-controls', 'palette-listbox');
    expect(input()).toHaveAttribute('aria-autocomplete', 'list');
    expect(screen.getByRole('listbox', { name: 'Results' })).toHaveAttribute('id', 'palette-listbox');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
  });
});
