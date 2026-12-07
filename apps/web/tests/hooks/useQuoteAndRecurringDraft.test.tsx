import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useQuoteDraft } from '@/hooks/useQuoteDraft';
import { useRecurringDraft } from '@/hooks/useRecurringDraft';

import { json, mockFetch } from '../helpers/fetch';
import { QueryWrapper } from '../helpers/render';

const CLIENT = { id: 'c1', name: 'Ada Ltd', email: 'ada@example.com', preferred_currency: 'NGN', default_payment_terms_days: 14 };

const line = (unit_price: string, quantity = 1) => ({ id: crypto.randomUUID(), description: 'Work', quantity, unit_price });

describe('useQuoteDraft totals', () => {
  async function ready() {
    mockFetch([{ match: 'GET /api/clients', respond: () => [CLIENT] }]);
    const hook = renderHook(() => useQuoteDraft(), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.clientsLoaded).toBe(true));
    return hook;
  }

  it('applies VAT, takes WHT off what is payable, and works the deposit out of the net amount', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('10000')]);
      result.current.setTaxText('7.5');
      result.current.setWhtText('5');
      result.current.setDepositText('50');
    });

    expect(result.current.subtotalMinor).toBe(1_000_000);
    expect(result.current.taxMinor).toBe(75_000);
    expect(result.current.whtMinor).toBe(50_000);
    expect(result.current.grossMinor).toBe(1_075_000);
    expect(result.current.netMinor).toBe(1_025_000);
    expect(result.current.depositMinor).toBe(512_500);
  });

  it('rounds half up for tax, WHT and deposit', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('2')]); // 200 kobo
      result.current.setTaxText('7.25'); // 14.5 -> 15
      result.current.setWhtText('0.25'); // 0.5 -> 1
      result.current.setDepositText('50');
    });

    expect(result.current.taxMinor).toBe(15);
    expect(result.current.whtMinor).toBe(1);
    expect(result.current.netMinor).toBe(214); // 200 + 15 - 1
    expect(result.current.depositMinor).toBe(107);
  });

  it('keeps percentages between 0 and 100', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('100')]);
      result.current.setTaxText('250');
      result.current.setWhtText('-20');
    });

    expect(result.current.taxPercent).toBe(100);
    expect(result.current.whtPercent).toBe(0);
    expect(result.current.taxMinor).toBe(10_000);
  });

  it('never lets WHT push the net amount below zero', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('100')]);
      result.current.setWhtText('100');
      result.current.setTaxText('0');
    });

    expect(result.current.netMinor).toBe(0);
    expect(result.current.depositMinor).toBe(0);
  });
});

describe('useRecurringDraft totals', () => {
  async function ready() {
    mockFetch([{ match: 'GET /api/clients', respond: () => [CLIENT] }, { match: 'GET /api/', respond: () => json({}) }]);
    const hook = renderHook(() => useRecurringDraft(), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.clientsLoaded).toBe(true));
    return hook;
  }

  it('starts with a retainer line and no tax', async () => {
    const { result } = await ready();

    expect(result.current.subtotalMinor).toBe(5_000_000);
    expect(result.current.taxMinor).toBe(0);
    expect(result.current.totalMinor).toBe(5_000_000);
  });

  it('adds tax and subtracts withholding tax', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('1000')]);
      result.current.setTaxText('7.5');
      result.current.setWhtText('5');
    });

    expect(result.current.taxMinor).toBe(7_500);
    expect(result.current.whtMinor).toBe(5_000);
    expect(result.current.totalMinor).toBe(102_500);
  });

  it('rounds half up (regression: 200 kobo at 7.25% is 15)', async () => {
    const { result } = await ready();

    act(() => {
      result.current.setItems([line('2')]);
      result.current.setTaxText('7.25');
    });

    expect(result.current.taxMinor).toBe(15);
  });
});
