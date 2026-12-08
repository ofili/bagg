import fs from 'node:fs';
import path from 'node:path';

import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useInvoiceDraft } from '@/hooks/useInvoiceDraft';
import { useQuoteDraft } from '@/hooks/useQuoteDraft';
import { formatMoney } from '@/lib/money';

import { mockFetch } from '../helpers/fetch';
import { QueryWrapper } from '../helpers/render';

/*
 * fixtures/money-vectors.json is the shared source of truth for money
 * arithmetic. The API tests (apps/api/tests/test_money.py) run the same file.
 * If the browser preview ever disagrees with the server, this fails first.
 */

interface Vector {
  description: string;
  currency: string;
  items: { description: string; quantity: number; unit_price_minor: number }[];
  discount_minor: number;
  tax_percent: number;
  wht_percent?: number;
  deposit_percent?: number;
  expected: {
    subtotal_minor: number;
    discounted_subtotal_minor: number;
    tax_minor: number;
    total_minor: number;
    wht_minor?: number;
    net_payable_minor?: number;
    deposit_amount_minor?: number;
    formatted_total: string;
  };
}

const FIXTURE = path.resolve(__dirname, '../../../../fixtures/money-vectors.json');
const vectors = (JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { test_cases: Vector[] }).test_cases;

/** Major units as a person would type them: 25000000 minor -> "250000.00". */
const typed = (minor: number) => (minor / 100).toFixed(2);

const CLIENT = (currency: string) => ({
  id: 'c1',
  name: 'Ada Ltd',
  email: 'ada@example.com',
  preferred_currency: currency,
  default_payment_terms_days: 14,
});

const lines = (vector: Vector) =>
  vector.items.map((item) => ({
    id: crypto.randomUUID(),
    description: item.description,
    quantity: item.quantity,
    unit_price: typed(item.unit_price_minor),
  }));

describe('shared money vectors', () => {
  it('loads the shared file, with the half-up rounding cases', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(6);
    expect(vectors.some((v) => v.description.includes('half-up'))).toBe(true);
  });

  describe.each(vectors.map((vector) => [vector.description, vector] as const))('%s', (_name, vector) => {
    it('gives the same invoice totals as the server', async () => {
      mockFetch([
        { match: 'GET /api/clients', respond: () => [CLIENT(vector.currency)] },
        { match: 'GET /api/payments/profiles/validate', respond: () => ({ has_profile: true }) },
      ]);
      const { result } = renderHook(() => useInvoiceDraft(), { wrapper: QueryWrapper });
      await waitFor(() => expect(result.current.clientsLoaded).toBe(true));

      act(() => {
        result.current.setItems(lines(vector));
        result.current.setDiscountText(typed(vector.discount_minor));
        result.current.setTaxText(String(vector.tax_percent));
      });

      expect(result.current.subtotalMinor).toBe(vector.expected.subtotal_minor);
      expect(result.current.subtotalMinor - result.current.discountMinor).toBe(vector.expected.discounted_subtotal_minor);
      expect(result.current.taxMinor).toBe(vector.expected.tax_minor);
      expect(result.current.totalMinor).toBe(vector.expected.total_minor);
      expect(formatMoney(result.current.totalMinor, vector.currency)).toBe(vector.expected.formatted_total);
    });

    it('gives the same quote totals as the server, including withholding tax and deposit', async () => {
      mockFetch([{ match: 'GET /api/clients', respond: () => [CLIENT(vector.currency)] }]);
      const { result } = renderHook(() => useQuoteDraft(), { wrapper: QueryWrapper });
      await waitFor(() => expect(result.current.clientsLoaded).toBe(true));

      act(() => {
        result.current.handleClientChange('c1');
        result.current.setItems(lines(vector));
        result.current.setDiscountText(typed(vector.discount_minor));
        result.current.setTaxText(String(vector.tax_percent));
        result.current.setWhtText(String(vector.wht_percent ?? 0));
        result.current.setDepositText(String(vector.deposit_percent ?? 0));
      });

      const { expected } = vector;

      expect(result.current.subtotalMinor).toBe(expected.subtotal_minor);
      expect(result.current.taxMinor).toBe(expected.tax_minor);
      expect(result.current.grossMinor).toBe(expected.total_minor);
      expect(result.current.whtMinor).toBe(expected.wht_minor ?? 0);
      expect(result.current.netMinor).toBe(expected.net_payable_minor ?? expected.total_minor);

      if (expected.deposit_amount_minor !== undefined) {
        expect(result.current.depositMinor).toBe(expected.deposit_amount_minor);
      }
    });
  });
});
