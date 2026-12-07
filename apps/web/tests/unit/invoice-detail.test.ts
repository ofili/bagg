import { describe, expect, it } from 'vitest';

import {
  deriveInvoiceState,
  getReceiptItems,
  invoiceShareLinks,
  safeAmount,
  safeExternalUrl,
  todayIso,
  validateDeliveryEmail,
  validateRecordPayment,
  type InvoiceDetail,
  type PaymentClaim,
} from '@/lib/invoice-detail';

const invoice = (over: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  id: 'inv-1',
  bagg_reference: 'BAG-1',
  invoice_number: 'INV-0042',
  client_id: 'c-1',
  currency: 'NGN',
  status: 'sent',
  issue_date: '2026-11-01',
  due_date: '2026-11-30',
  items: [],
  subtotal_minor: 10_000_000,
  discount_minor: 0,
  tax_minor: 0,
  total_minor: 10_000_000,
  amount_paid_minor: 0,
  created_at: '2026-11-01T09:00:00Z',
  ...over,
});

const claim = (status: string): PaymentClaim => ({
  id: `claim-${status}`,
  amount_minor: 100,
  payment_date: '2026-11-20',
  status,
  created_at: '2026-11-20T10:00:00Z',
});

describe('todayIso', () => {
  it('is the local calendar date, zero-padded', () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(todayIso(new Date(2026, 11, 31, 0, 1))).toBe('2026-12-31');
  });
});

describe('safeAmount', () => {
  it('passes real amounts and zeroes everything else', () => {
    expect(safeAmount(1234)).toBe(1234);
    expect(safeAmount(0)).toBe(0);
    expect(safeAmount(-50)).toBe(0);
    expect(safeAmount(Number.NaN)).toBe(0);
    expect(safeAmount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(safeAmount('100')).toBe(0);
    expect(safeAmount(null)).toBe(0);
    expect(safeAmount(undefined)).toBe(0);
  });
});

describe('safeExternalUrl', () => {
  it('only lets https links through', () => {
    expect(safeExternalUrl('https://files.example.com/proof.png')).toBe('https://files.example.com/proof.png');
    expect(safeExternalUrl('http://files.example.com/proof.png')).toBeNull();
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>')).toBeNull();
    expect(safeExternalUrl('//evil.example')).toBeNull();
    expect(safeExternalUrl('not a url')).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
  });
});

describe('getReceiptItems', () => {
  it('accepts a bare list or an { items } wrapper', () => {
    expect(getReceiptItems([{ id: 'r1' }])).toEqual([{ id: 'r1' }]);
    expect(getReceiptItems({ items: [{ id: 'r1' }] })).toEqual([{ id: 'r1' }]);
  });

  it('rejects anything else, so a malformed answer is reported rather than shown as "no receipts"', () => {
    expect(getReceiptItems({ items: 'nope' })).toBeNull();
    expect(getReceiptItems({ detail: 'x' })).toBeNull();
    expect(getReceiptItems('x')).toBeNull();
    expect(getReceiptItems(null)).toBeNull();
    expect(getReceiptItems(undefined)).toBeNull();
  });
});

describe('deriveInvoiceState: what is owed', () => {
  it('owes the total when nothing has been paid', () => {
    const state = deriveInvoiceState(invoice(), [], null);
    expect(state).toMatchObject({ netPayable: 10_000_000, paidMinor: 0, balanceMinor: 10_000_000 });
  });

  it('works the balance out from the total and what was paid', () => {
    const state = deriveInvoiceState(invoice({ amount_paid_minor: 4_000_000 }), [], null);
    expect(state.balanceMinor).toBe(6_000_000);
  });

  it('prefers the server\'s own remaining figure, then its balance due, over arithmetic', () => {
    expect(deriveInvoiceState(invoice({ amount_paid_minor: 4_000_000, remaining_minor: 5_500_000, balance_due_minor: 1 }), [], null).balanceMinor).toBe(5_500_000);
    expect(deriveInvoiceState(invoice({ amount_paid_minor: 4_000_000, balance_due_minor: 5_000_000 }), [], null).balanceMinor).toBe(5_000_000);
  });

  it('owes the net payable (after withholding tax) rather than the gross total when there is one', () => {
    const state = deriveInvoiceState(invoice({ net_payable_minor: 9_500_000, wht_minor: 500_000 }), [], null);
    expect(state.netPayable).toBe(9_500_000);
    expect(state.balanceMinor).toBe(9_500_000);
  });

  it('ignores a zero or missing net payable', () => {
    expect(deriveInvoiceState(invoice({ net_payable_minor: 0 }), [], null).netPayable).toBe(10_000_000);
    expect(deriveInvoiceState(invoice({ net_payable_minor: undefined }), [], null).netPayable).toBe(10_000_000);
  });

  it('never shows a negative balance, even if more was paid than owed', () => {
    const state = deriveInvoiceState(invoice({ amount_paid_minor: 12_000_000 }), [], null);
    expect(state.balanceMinor).toBe(0);
  });

  it('has nothing to say before the invoice has loaded', () => {
    expect(deriveInvoiceState(null, [], null)).toEqual({
      netPayable: 0,
      paidMinor: 0,
      balanceMinor: 0,
      pendingClaims: [],
      hasPendingClaims: false,
      canRecordPayment: false,
      canRecall: false,
    });
  });
});

describe('deriveInvoiceState: when a payment can be recorded', () => {
  const can = (over: Partial<InvoiceDetail>, claims: PaymentClaim[] = [], claimsError: string | null = null) =>
    deriveInvoiceState(invoice(over), claims, claimsError).canRecordPayment;

  it.each(['issued', 'sent', 'viewed', 'overdue', 'partially_paid'])('is allowed on a %s invoice with a balance', (status) => {
    expect(can({ status })).toBe(true);
  });

  it.each(['draft', 'paid', 'cancelled', 'void'])('is never allowed on a %s invoice', (status) => {
    expect(can({ status })).toBe(false);
  });

  it('is not allowed when nothing is left to pay', () => {
    expect(can({ amount_paid_minor: 10_000_000 })).toBe(false);
    expect(can({ remaining_minor: 0 })).toBe(false);
  });

  it('is not allowed while a client\'s claim waits for review', () => {
    expect(can({}, [claim('pending')])).toBe(false);
  });

  it('is allowed again once claims are resolved', () => {
    expect(can({}, [claim('confirmed'), claim('rejected')])).toBe(true);
  });

  it('is not allowed when the claims could not be loaded: unknown means "do not allow"', () => {
    expect(can({}, [], 'Payment claims could not be loaded.')).toBe(false);
  });
});

describe('deriveInvoiceState: when an invoice can be recalled to draft', () => {
  const recall = (over: Partial<InvoiceDetail>, claims: PaymentClaim[] = [], claimsError: string | null = null) =>
    deriveInvoiceState(invoice(over), claims, claimsError).canRecall;

  it.each(['issued', 'sent', 'viewed', 'overdue'])('is allowed on an unpaid %s invoice', (status) => {
    expect(recall({ status })).toBe(true);
  });

  it.each(['draft', 'paid', 'partially_paid', 'cancelled', 'void'])('is not allowed on a %s invoice', (status) => {
    expect(recall({ status })).toBe(false);
  });

  it('is never allowed once any money has been paid', () => {
    expect(recall({ amount_paid_minor: 1 })).toBe(false);
  });

  it('is not allowed with a pending claim, or when claims are unknown', () => {
    expect(recall({}, [claim('pending')])).toBe(false);
    expect(recall({}, [], 'Payment claims could not be loaded.')).toBe(false);
  });
});

describe('validateRecordPayment', () => {
  const base = { hasPendingClaims: false, confirmed: true, amountMinor: 100_000, balanceMinor: 600_000 };

  it('accepts a part payment and the exact balance', () => {
    expect(validateRecordPayment(base)).toEqual({ ok: true, amountMinor: 100_000 });
    expect(validateRecordPayment({ ...base, amountMinor: 600_000 })).toEqual({ ok: true, amountMinor: 600_000 });
  });

  it('refuses to record money the person has not confirmed arrived', () => {
    expect(validateRecordPayment({ ...base, confirmed: false })).toEqual({
      ok: false,
      error: 'Confirm that the funds have arrived before recording this payment.',
    });
  });

  it.each([0, -1])('refuses an amount of %i', (amountMinor) => {
    expect(validateRecordPayment({ ...base, amountMinor })).toEqual({ ok: false, error: 'Enter the amount you received.' });
  });

  it('refuses more than is owed, by even one kobo', () => {
    expect(validateRecordPayment({ ...base, amountMinor: 600_001 })).toEqual({
      ok: false,
      error: 'The amount received cannot exceed the outstanding balance.',
    });
  });

  it('puts an unresolved claim before every other problem', () => {
    expect(validateRecordPayment({ ...base, hasPendingClaims: true, confirmed: false, amountMinor: 0 })).toEqual({
      ok: false,
      error: 'Resolve the pending payment claim before recording another payment.',
    });
  });

  it('checks confirmation before the amount', () => {
    expect(validateRecordPayment({ ...base, confirmed: false, amountMinor: 0 })).toMatchObject({
      error: 'Confirm that the funds have arrived before recording this payment.',
    });
  });
});

describe('validateDeliveryEmail', () => {
  it('accepts an ordinary address, with or without padding', () => {
    expect(validateDeliveryEmail('ada@example.com')).toBeNull();
    expect(validateDeliveryEmail('  ada@example.com  ')).toBeNull();
    expect(validateDeliveryEmail('ada.obi+billing@mail.example.co.uk')).toBeNull();
  });

  it('asks for an address when there is none', () => {
    expect(validateDeliveryEmail('')).toBe('Enter the client’s email address, or choose WhatsApp.');
    expect(validateDeliveryEmail('   ')).toBe('Enter the client’s email address, or choose WhatsApp.');
  });

  it.each(['ada', 'ada@', '@example.com', 'ada@example', 'ada @example.com', 'a@b@c.com'])('rejects %j', (email) => {
    expect(validateDeliveryEmail(email)).toBe('Enter a valid email address.');
  });
});

describe('invoiceShareLinks', () => {
  const shared = invoice({ share_token: 'tok123', client_name: 'Ada Ltd' });

  it('builds the public client link and a WhatsApp message containing it', () => {
    const { shareUrl, whatsappHref } = invoiceShareLinks(shared, 'https://app.bagg.ng');

    expect(shareUrl).toBe('https://app.bagg.ng/i/tok123');
    expect(whatsappHref).toBe(
      `https://wa.me/?text=${encodeURIComponent('Hi Ada Ltd, here is invoice INV-0042: https://app.bagg.ng/i/tok123')}`,
    );
  });

  it('falls back to a friendly greeting when the client has no name', () => {
    const { whatsappHref } = invoiceShareLinks(invoice({ share_token: 't', client_name: null }), 'https://app.bagg.ng');
    expect(decodeURIComponent(whatsappHref!)).toContain('Hi there,');
  });

  it('offers no link until the invoice has a share token', () => {
    expect(invoiceShareLinks(invoice({ share_token: null }), 'https://app.bagg.ng')).toEqual({ shareUrl: null, whatsappHref: undefined });
    expect(invoiceShareLinks(null, 'https://app.bagg.ng')).toEqual({ shareUrl: null, whatsappHref: undefined });
  });

  it('gives no copyable URL when there is no browser origin (server rendering)', () => {
    expect(invoiceShareLinks(shared, null).shareUrl).toBeNull();
  });
});
