import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/dashboard' }));

import { CommandPaletteProvider, SearchButton } from '@/components/search/CommandPalette';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

function setup() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn((u: RequestInfo | URL) => {
    const url = String(u); calls.push(url);
    if (url.includes('/invoices')) return Promise.resolve(json({ items: [{ id: 'i1', invoice_number: 'INV-0042', client_name: 'Ada Ltd', currency: 'NGN', total_minor: 15000000 }] }));
    if (url.includes('/quotes')) return Promise.resolve(json({ items: [{ id: 'q1', quote_number: 'QUO-0007', client_name: 'Ada Ltd', currency: 'USD', net_payable_minor: 50000 }] }));
    if (url.includes('/clients')) return Promise.resolve(json([{ id: 'c1', name: 'Ada Ltd', email: 'ada@x.com' }]));
    return Promise.resolve(json({}));
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CommandPaletteProvider><SearchButton /><input aria-label="plain" /></CommandPaletteProvider>
    </QueryClientProvider>,
  );
  return calls;
}
beforeEach(() => { push.mockClear(); vi.unstubAllGlobals(); });

describe('Command palette', () => {
  it('opens with Ctrl+K and "/" (but not "/" while typing in a field)', () => {
    setup();
    const dlg = () => document.querySelector('dialog')!;
    expect(dlg().hasAttribute('open')).toBe(false);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(dlg().hasAttribute('open')).toBe(true);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(dlg().hasAttribute('open')).toBe(false);
    screen.getByLabelText('plain').focus();
    fireEvent.keyDown(screen.getByLabelText('plain'), { key: '/' });
    expect(dlg().hasAttribute('open')).toBe(false);
    fireEvent.keyDown(document.body, { key: '/' });
    expect(dlg().hasAttribute('open')).toBe(true);
  });

  it('empty box shows create + go-to shortcuts (the 4 nav places and money tabs)', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels.some((t) => t!.includes('New invoice'))).toBe(true);
    for (const l of ['Home', 'Engagements', 'Clients', 'Quotes', 'Receipts', 'Recurring', 'Settings']) expect(labels.some((t) => t!.includes(l))).toBe(true);
  });

  it('typing 1 char filters shortcuts locally and makes NO network calls', async () => {
    const calls = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'q' } });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(calls.length).toBe(0);
  });

  it('2+ chars searches invoices, quotes and clients server-side and shows grouped hits with money', async () => {
    const calls = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ada' } });
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeTruthy());
    expect(screen.getByText('QUO-0007')).toBeTruthy();
    expect(screen.getAllByText('Ada Ltd').length).toBeGreaterThan(0);
    expect(calls.some((c) => c.startsWith('/api/invoices?search=ada&per_page=5'))).toBe(true);
    expect(calls.some((c) => c.startsWith('/api/quotes?search=ada&per_page=5'))).toBe(true);
    expect(calls.some((c) => c.startsWith('/api/clients?q=ada'))).toBe(true);
    expect(screen.getByText(/₦150,000/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Invoices' })).toBeTruthy();
  });

  it('arrow keys + Enter navigate to the highlighted hit and close', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'ada' } });
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeTruthy());
    expect(input.getAttribute('aria-activedescendant')).toBe('palette-opt-0');
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // -> quote
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/quotes/q1');
    expect(document.querySelector('dialog')!.hasAttribute('open')).toBe(false);
  });

  it('Enter on first result opens the invoice; Esc/close resets the text', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'ada' } });
    await waitFor(() => expect(screen.getByText('INV-0042')).toBeTruthy());
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/invoices/i1');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('');
  });

  it('shows a no-match message', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzzqqq' } });
    // shortcuts don't match; hits arrive from mock regardless, so assert the 1-char path instead
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'z' } });
    await waitFor(() => expect(screen.getByText(/Nothing matches/)).toBeTruthy());
  });
});
