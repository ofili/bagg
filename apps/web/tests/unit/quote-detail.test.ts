import { describe, expect, it } from 'vitest';

import {
  buildQuotePayload,
  canStartRevision,
  fromMinor,
  isEditableDraft,
  newDraftItem,
  priceToMinor,
  quoteToForm,
  validateQuoteForm,
  type QuoteDetail,
  type QuoteForm,
} from '@/lib/quote-detail';

const quote = (over: Partial<QuoteDetail> = {}): QuoteDetail => ({
  id: 'q-1',
  bagg_reference: 'BAG-Q1',
  quote_number: 'QUO-0007',
  workspace_id: 'w-1',
  client_id: 'c-1',
  sequence_number: 7,
  version: 1,
  currency: 'NGN',
  status: 'draft',
  is_expired: false,
  issue_date: '2026-11-01',
  expires_at: '2026-12-01',
  items: [{ id: 'l1', position: 1, description: 'Brand identity', quantity: 2, unit_price_minor: 5_000_000, total_minor: 10_000_000 }],
  subtotal_minor: 10_000_000,
  discount_minor: 250_050,
  tax_rate_percent: 7.5,
  tax_minor: 0,
  total_minor: 0,
  wht_rate_percent: 5,
  wht_minor: 0,
  net_payable_minor: 0,
  deposit_percentage: 40,
  notes: 'Thanks',
  created_at: '2026-11-01T09:00:00Z',
  updated_at: '2026-11-01T09:00:00Z',
  ...over,
});

const form = (over: Partial<QuoteForm> = {}): QuoteForm => ({
  ...quoteToForm(quote()),
  ...over,
});

describe('money conversion', () => {
  it('turns typed amounts into minor units, exactly', () => {
    expect(priceToMinor('250.50')).toBe(25_050);
    expect(priceToMinor('0.01')).toBe(1);
    expect(priceToMinor('1000000')).toBe(100_000_000);
    expect(priceToMinor('19.99')).toBe(1_999);
  });

  it('treats blank, invalid and negative amounts as zero', () => {
    for (const bad of ['', '  ', 'abc', '-5', 'NaN', 'Infinity']) {
      expect(priceToMinor(bad), JSON.stringify(bad)).toBe(0);
    }
  });

  it('shows minor units as a two-decimal amount, tolerating missing values', () => {
    expect(fromMinor(25_050)).toBe('250.50');
    expect(fromMinor(0)).toBe('0.00');
    expect(fromMinor(null)).toBe('0.00');
    expect(fromMinor(undefined)).toBe('0.00');
  });

  it('round-trips every two-decimal amount up to 1,000.00 without drifting', () => {
    for (let cents = 0; cents <= 100_000; cents += 1) {
      expect(priceToMinor(fromMinor(cents)), `${cents}`).toBe(cents);
    }
  });
});

describe('what can be done with a quote', () => {
  it('only a draft is edited in place', () => {
    expect(isEditableDraft({ status: 'draft' })).toBe(true);
    for (const status of ['issued', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'converted']) {
      expect(isEditableDraft({ status }), status).toBe(false);
    }
  });

  it('an issued quote can be revised until the client has accepted it', () => {
    for (const status of ['issued', 'sent', 'viewed', 'review_requested', 'declined']) {
      expect(canStartRevision({ status }), status).toBe(true);
    }
    for (const status of ['draft', 'accepted', 'converted', 'expired']) {
      expect(canStartRevision({ status }), status).toBe(false);
    }
  });
});

describe('quoteToForm', () => {
  it('fills every field, with amounts as people type them', () => {
    expect(quoteToForm(quote())).toMatchObject({
      clientId: 'c-1',
      currency: 'NGN',
      issueDate: '2026-11-01',
      expiresAt: '2026-12-01',
      discount: '2500.50',
      taxRate: '7.5',
      whtRate: '5',
      depositPercentage: '40',
      notes: 'Thanks',
      items: [{ _key: 'l1', description: 'Brand identity', quantity: '2', unit_price: '50000.00' }],
    });
  });

  it('leaves the deposit blank when the quote has none, rather than showing 0', () => {
    expect(quoteToForm(quote({ deposit_percentage: null })).depositPercentage).toBe('');
    expect(quoteToForm(quote({ deposit_percentage: undefined })).depositPercentage).toBe('');
  });

  it('copes with missing optional values', () => {
    const f = quoteToForm(quote({ notes: null, tax_rate_percent: undefined as never, wht_rate_percent: undefined as never }));
    expect(f.notes).toBe('');
    expect(f.taxRate).toBe('0');
    expect(f.whtRate).toBe('0');
  });

  it('gives every line a stable key', () => {
    const f = quoteToForm(quote({ items: [{ id: '', position: 1, description: 'x', quantity: 1, unit_price_minor: 1, total_minor: 1 }] }));
    expect(f.items[0]._key.length).toBeGreaterThan(0);
    expect(newDraftItem()).toMatchObject({ description: '', quantity: '1', unit_price: '0.00' });
    expect(newDraftItem()._key).not.toBe(newDraftItem()._key);
  });
});

describe('validateQuoteForm', () => {
  it('passes a complete form', () => {
    expect(validateQuoteForm(form())).toBeNull();
  });

  it.each([
    ['no client', { clientId: '  ' }, 'A client is required.'],
    ['no currency', { currency: '' }, 'Currency is required.'],
    ['no issue date', { issueDate: '' }, 'Issue and expiry dates are required.'],
    ['no expiry date', { expiresAt: '' }, 'Issue and expiry dates are required.'],
    ['expiry before issue', { issueDate: '2026-11-10', expiresAt: '2026-11-09' }, 'Expiry date cannot be before the issue date.'],
    ['no line items', { items: [] }, 'Add at least one line item.'],
    ['tax over 100', { taxRate: '100.01' }, 'Tax rate must be between 0 and 100.'],
    ['negative tax', { taxRate: '-1' }, 'Tax rate must be between 0 and 100.'],
    ['tax that is not a number', { taxRate: 'abc' }, 'Tax rate must be between 0 and 100.'],
    ['WHT over 100', { whtRate: '101' }, 'WHT rate must be between 0 and 100.'],
    ['deposit over 100', { depositPercentage: '150' }, 'Deposit percentage must be between 0 and 100.'],
  ])('rejects %s', (_name, over, message) => {
    expect(validateQuoteForm(form(over))).toBe(message);
  });

  it('accepts an expiry on the issue date, and 0 and 100 as rates', () => {
    expect(validateQuoteForm(form({ issueDate: '2026-11-10', expiresAt: '2026-11-10' }))).toBeNull();
    expect(validateQuoteForm(form({ taxRate: '0', whtRate: '100', depositPercentage: '100' }))).toBeNull();
  });

  it('a blank deposit is fine: it means none', () => {
    expect(validateQuoteForm(form({ depositPercentage: '' }))).toBeNull();
  });

  it('names the line item that has the problem', () => {
    const item = (over: Record<string, string>) => ({ _key: 'k', description: 'ok', quantity: '1', unit_price: '10', ...over });

    expect(validateQuoteForm(form({ items: [item({}), item({ description: '  ' })] }))).toBe('Enter a description for line item 2.');
    expect(validateQuoteForm(form({ items: [item({ quantity: '0' })] }))).toBe('Quantity for line item 1 must be a whole number of at least 1.');
    expect(validateQuoteForm(form({ items: [item({ quantity: '1.5' })] }))).toBe('Quantity for line item 1 must be a whole number of at least 1.');
    expect(validateQuoteForm(form({ items: [item({ unit_price: '-1' })] }))).toBe('Enter a valid unit price for line item 1.');
    expect(validateQuoteForm(form({ items: [item({ unit_price: 'abc' })] }))).toBe('Enter a valid unit price for line item 1.');
  });
});

describe('buildQuotePayload', () => {
  it('sends minor units, trimmed text and rates as numbers', () => {
    expect(
      buildQuotePayload(
        form({
          currency: ' ngn ',
          notes: '  Thanks  ',
          items: [{ _key: 'k', description: '  Brand identity ', quantity: '2', unit_price: '1500.50' }],
        }),
      ),
    ).toEqual({
      client_id: 'c-1',
      currency: 'NGN',
      issue_date: '2026-11-01',
      expires_at: '2026-12-01',
      items: [{ description: 'Brand identity', quantity: 2, unit_price_minor: 150_050 }],
      discount_minor: 250_050,
      tax_rate_percent: 7.5,
      wht_rate_percent: 5,
      deposit_percentage: 40,
      notes: 'Thanks',
    });
  });

  it('sends no deposit and no notes when those are blank, never 0 or an empty string', () => {
    const payload = buildQuotePayload(form({ depositPercentage: '  ', notes: '   ' }));

    expect(payload.deposit_percentage).toBeNull();
    expect(payload.notes).toBeNull();
  });

  it('keeps a deliberate 0% deposit distinct from none', () => {
    expect(buildQuotePayload(form({ depositPercentage: '0' })).deposit_percentage).toBe(0);
  });
});
