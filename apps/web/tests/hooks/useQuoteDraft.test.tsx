import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useQuoteDraft } from '@/hooks/useQuoteDraft';

import { json, mockFetch, type FetchRoute } from '../helpers/fetch';
import { QueryWrapper } from '../helpers/render';

const CLIENT = { id: 'c1', name: 'Ada Ltd', email: 'ada@example.com', preferred_currency: 'USD', default_payment_terms_days: 14 };

const line = (over: Partial<{ description: string; quantity: number; unit_price: string }> = {}) => ({
  id: crypto.randomUUID(),
  description: 'Brand identity',
  quantity: 1,
  unit_price: '1000',
  ...over,
});

async function ready(extra: FetchRoute[] = []) {
  const fetchMock = mockFetch([...extra, { match: 'GET /api/clients', respond: () => [CLIENT] }]);
  const hook = renderHook(() => useQuoteDraft(), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.clientsLoaded).toBe(true));
  act(() => hook.result.current.handleClientChange('c1'));
  act(() => hook.result.current.setItems([line()]));
  return { ...hook, fetchMock };
}

type Draft = ReturnType<typeof useQuoteDraft>;
const change = (result: { current: Draft }, fn: (draft: Draft) => void) => act(() => fn(result.current));

describe('useQuoteDraft: picking a client', () => {
  it('quotes in the client\'s preferred currency', async () => {
    const { result } = await ready();

    expect(result.current.selectedClientId).toBe('c1');
    expect(result.current.currency).toBe('USD');
  });
});

describe('useQuoteDraft: validation', () => {
  it('asks for a client first', async () => {
    mockFetch([{ match: 'GET /api/clients', respond: () => [CLIENT] }]);
    const { result } = renderHook(() => useQuoteDraft(), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.clientsLoaded).toBe(true));
    change(result, (d) => d.setSelectedClientId(''));

    expect(result.current.validate()).toBe('Pick a client first, or add one under Clients.');
  });

  it('passes a complete quote', async () => {
    const { result } = await ready();
    expect(result.current.validate()).toBeNull();
  });

  it.each([
    ['no line items', () => [], 'Add at least one line item.'],
    ['a blank description', () => [line({ description: '  ' })], 'Give every line item a description.'],
    ['a zero quantity', () => [line({ quantity: 0 })], 'Every line item must have a valid quantity.'],
    ['no price at all', () => [line({ unit_price: '' })], 'The quote total is zero. Add a price to at least one line item.'],
  ])('rejects %s', async (_label, items, message) => {
    const { result } = await ready();
    change(result, (d) => d.setItems(items()));

    expect(result.current.validate()).toBe(message);
  });

  it('rejects a discount bigger than the subtotal', async () => {
    const { result } = await ready();
    change(result, (d) => d.setDiscountText('1500'));

    expect(result.current.validate()).toBe('The discount cannot exceed the subtotal.');
  });

  it('rejects a quote that withholding tax would reduce to nothing', async () => {
    const { result } = await ready();
    change(result, (d) => d.setWhtText('100'));

    expect(result.current.validate()).toBe('The net payable amount must be greater than zero.');
  });

  it('needs a sensible validity period', async () => {
    const { result } = await ready();
    change(result, (d) => d.setValidityDays(0));

    expect(result.current.validate()).toBe('Select a valid quote validity period.');
  });

  describe('expense policy', () => {
    it('needs at least one reimbursable category', async () => {
      const { result } = await ready();
      change(result, (d) => {
        d.setHasExpensePolicy(true);
        d.setReimbursableCategoriesText(' , ,');
      });

      expect(result.current.validate()).toBe('Add at least one reimbursable expense category.');
    });

    it('does not let one expense need approval above the total cap', async () => {
      const { result } = await ready();
      change(result, (d) => {
        d.setHasExpensePolicy(true);
        d.setReimbursableCategoriesText('Travel');
        d.setExpenseThresholdText('500');
        d.setExpenseCapText('100');
      });

      expect(result.current.validate()).toBe('The expense approval amount cannot be higher than the total expense cap.');
    });

    it('is happy with a consistent policy', async () => {
      const { result } = await ready();
      change(result, (d) => {
        d.setHasExpensePolicy(true);
        d.setReimbursableCategoriesText('Travel');
        d.setExpenseThresholdText('100');
        d.setExpenseCapText('500');
      });

      expect(result.current.validate()).toBeNull();
    });
  });
});

describe('useQuoteDraft: saving', () => {
  it('sends the whole quote in minor units, with the rates as entered', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/quotes', respond: () => json({ id: 'q-1' }, 201) }]);
    change(result, (d) => {
      d.setItems([line({ description: '  Brand identity  ', quantity: 2, unit_price: '1500.50' })]);
      d.setDiscountText('100');
      d.setTaxText('7.5');
      d.setWhtText('5');
      d.setDepositText('40');
      d.setValidityDays(14);
      d.setNotes('  Thanks  ');
    });

    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBe('q-1');

    const post = fetchMock.calls.find((call) => call.method === 'POST')!;
    expect(post.init?.credentials).toBe('include');
    expect(JSON.parse(String(post.init?.body))).toEqual({
      client_id: 'c1',
      currency: 'USD',
      validity_days: 14,
      items: [{ description: 'Brand identity', quantity: 2, unit_price_minor: 150_050 }],
      discount_minor: 10_000,
      tax_rate_percent: 7.5,
      wht_rate_percent: 5,
      deposit_percentage: 40,
      has_expense_policy: false,
      expense_policy: null,
      notes: 'Thanks',
    });
  });

  it('includes a tidy expense policy: unique trimmed categories, and limits only when set', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/quotes', respond: () => json({ id: 'q-1' }, 201) }]);
    change(result, (d) => {
      d.setHasExpensePolicy(true);
      d.setReimbursableCategoriesText('Travel, props ,Travel,, Props');
      d.setExpenseThresholdText('250');
      d.setExpenseCapText('');
    });

    await act(async () => void (await result.current.saveDraft()));

    const body = JSON.parse(String(fetchMock.calls.find((call) => call.method === 'POST')!.init?.body));
    expect(body.has_expense_policy).toBe(true);
    expect(body.expense_policy).toEqual({
      reimbursable_categories: ['Travel', 'props', 'Props'],
      per_expense_threshold_minor: 25_000,
      total_expense_cap_minor: null,
      client_approval_required: true,
    });
  });

  it('does not contact the server when the quote is invalid', async () => {
    const { result, fetchMock } = await ready();
    change(result, (d) => d.setItems([line({ unit_price: '' })]));
    const before = fetchMock.calls.length;

    let id: string | null = 'unset';
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBeNull();
    expect(result.current.errorMsg).toContain('The quote total is zero');
    expect(fetchMock.calls).toHaveLength(before);
  });

  it('shows the server\'s reason on failure and keeps the work', async () => {
    const { result } = await ready([{ match: 'POST /api/quotes', respond: () => json({ detail: 'Plan limit reached' }, 402) }]);

    let id: string | null = 'unset';
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBeNull();
    expect(result.current.errorMsg).toBe('Plan limit reached');
    expect(result.current.items).toHaveLength(1);
    expect(result.current.saving).toBe(false);
  });

  it('warns before a retry that could create a duplicate, if the server answers without an id', async () => {
    const { result } = await ready([{ match: 'POST /api/quotes', respond: () => json({}, 201) }]);

    let id: string | null = 'unset';
    await act(async () => {
      id = await result.current.saveDraft();
    });

    expect(id).toBeNull();
    expect(result.current.errorMsg).toBe(
      'The quote was submitted, but the server did not return a quote ID. Check your quotes before retrying.',
    );
  });
});

describe('useQuoteDraft: save and issue', () => {
  it('saves, then issues, and never sends it to the client', async () => {
    const { result, fetchMock } = await ready([
      { match: 'POST /api/quotes/q-1/finalize', respond: () => json({}) },
      { match: 'POST /api/quotes', respond: () => json({ id: 'q-1' }, 201) },
    ]);

    let outcome: unknown = null;
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toEqual({ id: 'q-1', issued: true });
    expect(fetchMock.calls.filter((call) => call.method === 'POST').map((call) => call.url)).toEqual([
      '/api/quotes',
      '/api/quotes/q-1/finalize',
    ]);
  });

  it('keeps the saved draft when issuing fails, and says so', async () => {
    const { result } = await ready([
      { match: 'POST /api/quotes/q-1/finalize', respond: () => json({ detail: 'Client email missing' }, 422) },
      { match: 'POST /api/quotes', respond: () => json({ id: 'q-1' }, 201) },
    ]);

    let outcome: unknown = null;
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toEqual({ id: 'q-1', issued: false });
    expect(result.current.errorMsg).toBe('Quote saved as a draft, but it could not be issued. Client email missing');
  });

  it('does not try to issue when nothing was saved', async () => {
    const { result, fetchMock } = await ready([{ match: 'POST /api/quotes', respond: () => json({ detail: 'nope' }, 500) }]);

    let outcome: unknown = 'unset';
    await act(async () => {
      outcome = await result.current.saveAndIssue();
    });

    expect(outcome).toBeNull();
    expect(fetchMock.calls.some((call) => call.url.includes('finalize'))).toBe(false);
  });
});
