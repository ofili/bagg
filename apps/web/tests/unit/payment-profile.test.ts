import { describe, expect, it } from 'vitest';

import {
  EMPTY_FORM,
  formFromProfile,
  formToPayload,
  isSecurePaymentLink,
  methodFromProfile,
  methodsFromFields,
  normaliseProfile,
  profileIsUsable,
  profileMethods,
  validateForm,
  type PaymentProfile,
  type ProfileForm,
} from '@/lib/payment-profile';

const profile = (over: Partial<PaymentProfile> = {}): PaymentProfile => ({
  id: 'p-1',
  currency: 'NGN',
  is_default: true,
  ...over,
});

const form = (over: Partial<ProfileForm> = {}): ProfileForm => ({ ...EMPTY_FORM, ...over });

const BANK = { bank_name: 'GTBank', account_name: 'Ada Obi', account_number: '0123456789' };

describe('validateForm: what may be saved', () => {
  it('needs all three bank details for a bank profile', () => {
    expect(validateForm(form(BANK), 'bank')).toBeNull();

    for (const missing of ['bank_name', 'account_name', 'account_number'] as const) {
      expect(validateForm(form({ ...BANK, [missing]: '   ' }), 'bank'), missing).toBe(
        'Enter the bank name, account name and account number.',
      );
    }
  });

  it('needs a number AND a name for mobile money', () => {
    expect(validateForm(form({ mobile_money_number: '08012345678', account_name: 'Ada' }), 'mobile_money')).toBeNull();
    expect(validateForm(form({ mobile_money_number: '08012345678' }), 'mobile_money')).toBe(
      'Enter the mobile money number and the account name.',
    );
    expect(validateForm(form({ account_name: 'Ada' }), 'mobile_money')).toBe(
      'Enter the mobile money number and the account name.',
    );
  });

  it('needs written instructions for an instructions profile', () => {
    expect(validateForm(form({ instructions: 'Pay by transfer, then WhatsApp the receipt.' }), 'instructions')).toBeNull();
    expect(validateForm(form({ instructions: '   ' }), 'instructions')).toBe(
      'Enter the payment instructions your clients should follow.',
    );
  });

  describe('payment links', () => {
    it('are required', () => {
      expect(validateForm(form({ payment_link: '  ' }), 'link')).toBe('Enter the payment link your clients should use.');
    });

    it.each(['https://paystack.com/pay/ada', '  https://pay.example.com/ada  '])(
      'accepts %j',
      (link) => {
        expect(validateForm(form({ payment_link: link }), 'link')).toBeNull();
      },
    );

    it('refuses an http link, because a client would open it unencrypted', () => {
      expect(validateForm(form({ payment_link: 'http://pay.example.com/ada' }), 'link')).toBe(
        'The payment link must use HTTPS.',
      );
    });

    it.each(['javascript:alert(1)', 'data:text/html,<script>', 'ftp://files.example.com/x', 'file:///etc/passwd'])(
      'refuses %j: only web links, so a client is never sent somewhere that runs code',
      (link) => {
        expect(validateForm(form({ payment_link: link }), 'link')).toBe('The payment link must use HTTPS.');
      },
    );

    it.each(['not a link', 'pay.example.com/ada', '//pay.example.com'])('refuses %j as not a link', (link) => {
      expect(validateForm(form({ payment_link: link }), 'link')).toBe(
        'Enter a payment link beginning with https://.',
      );
    });
  });

  describe('isSecurePaymentLink: what is worth warning about', () => {
    it.each(['https://pay.example.com/ada', '', null, undefined])('accepts %j', (link) => {
      expect(isSecurePaymentLink(link)).toBe(true);
    });

    it.each(['http://pay.example.com/ada', 'not a link', 'javascript:alert(1)'])('flags %j', (link) => {
      expect(isSecurePaymentLink(link)).toBe(false);
    });
  });

  it('only checks the fields of the method chosen', () => {
    // A half-typed bank form does not block saving a payment link.
    expect(validateForm(form({ bank_name: 'GT', payment_link: 'https://pay.example.com/ada' }), 'link')).toBeNull();
  });
});

describe('formToPayload: only the chosen method is saved', () => {
  const everything = form({
    ...BANK,
    routing_number: '044',
    payment_link: 'https://pay.example.com/ada',
    mobile_money_number: '08012345678',
    instructions: 'Quote the invoice number.',
  });

  it('a bank profile drops the link and mobile money number typed earlier', () => {
    expect(formToPayload(everything, 'bank')).toEqual({
      currency: 'NGN',
      bank_name: 'GTBank',
      account_name: 'Ada Obi',
      account_number: '0123456789',
      routing_number: '044',
      payment_link: null,
      mobile_money_number: null,
      instructions: 'Quote the invoice number.',
      is_default: true,
    });
  });

  it('a link profile drops every bank detail, so old account numbers are never saved by accident', () => {
    expect(formToPayload(everything, 'link')).toMatchObject({
      bank_name: null,
      account_name: null,
      account_number: null,
      routing_number: null,
      payment_link: 'https://pay.example.com/ada',
      mobile_money_number: null,
    });
  });

  it('a mobile money profile keeps the account name but no bank number', () => {
    expect(formToPayload(everything, 'mobile_money')).toMatchObject({
      bank_name: null,
      account_name: 'Ada Obi',
      account_number: null,
      mobile_money_number: '08012345678',
      payment_link: null,
    });
  });

  it('trims text, and sends nothing rather than an empty string', () => {
    const payload = formToPayload(form({ bank_name: '  GTBank  ', account_name: ' ', account_number: '' }), 'bank');

    expect(payload.bank_name).toBe('GTBank');
    expect(payload.account_name).toBeNull();
    expect(payload.account_number).toBeNull();
    expect(payload.instructions).toBeNull();
  });
});

describe('profileIsUsable: when a profile can be shown to a client', () => {
  it('believes the server when it says', () => {
    expect(profileIsUsable(profile({ is_usable: true }))).toBe(true);
    expect(profileIsUsable(profile({ is_usable: false, ...BANK }))).toBe(false);
  });

  describe('without a verdict from the server', () => {
    it('a complete bank profile is usable', () => {
      expect(profileIsUsable(profile(BANK))).toBe(true);
    });

    it('a half-filled bank profile is not: a client could be shown an account number with no name', () => {
      expect(profileIsUsable(profile({ bank_name: 'GTBank', account_number: '0123456789' }))).toBe(false);
      expect(profileIsUsable(profile({ account_name: 'Ada Obi' }))).toBe(false);
      expect(profileIsUsable(profile({ ...BANK, account_number: ' ' }))).toBe(false);
    });

    it('a web payment link is usable, anything else is not', () => {
      expect(profileIsUsable(profile({ payment_link: 'https://pay.example.com/ada' }))).toBe(true);
      expect(profileIsUsable(profile({ payment_link: 'javascript:alert(1)' }))).toBe(false);
      expect(profileIsUsable(profile({ payment_link: 'nonsense' }))).toBe(false);
    });

    it('mobile money needs an account name too', () => {
      expect(profileIsUsable(profile({ mobile_money_number: '0801', account_name: 'Ada' }))).toBe(true);
      expect(profileIsUsable(profile({ mobile_money_number: '0801' }))).toBe(false);
    });

    it('written instructions are enough on their own', () => {
      expect(profileIsUsable(profile({ instructions: 'Pay on delivery.' }))).toBe(true);
      expect(profileIsUsable(profile({ instructions: '   ' }))).toBe(false);
    });

    it('a complete mobile money profile is usable (the account name is not a "bank detail")', () => {
      expect(profileIsUsable(profile({ mobile_money_number: '08012345678', account_name: 'Ada Obi' }))).toBe(true);
    });

    it('a link with no host is not usable', () => {
      expect(profileIsUsable(profile({ payment_link: 'https://' }))).toBe(false);
    });

    it('an empty profile is not usable', () => {
      expect(profileIsUsable(profile())).toBe(false);
    });

    it('a broken bank section is not rescued by a valid link next to it', () => {
      expect(profileIsUsable(profile({ bank_name: 'GTBank', payment_link: 'https://pay.example.com/ada' }))).toBe(false);
    });
  });
});

describe('describing a profile', () => {
  it('names the methods the server lists, in readable words', () => {
    expect(profileMethods(profile({ methods: ['bank_transfer', 'payment_link', 'mobile_money', 'instructions'] }))).toEqual([
      'Bank transfer',
      'Payment link',
      'Mobile money',
      'Payment instructions',
    ]);
    expect(profileMethods(profile({ methods: ['crypto'] }))).toEqual(['crypto']);
    expect(profileMethods(profile({ methods: [] }))).toEqual([]);
  });

  it('works the methods out itself for older servers that do not list them', () => {
    expect(profileMethods(profile({ ...BANK, payment_link: 'https://x.co', mobile_money_number: '0801' }))).toEqual([
      'Bank transfer',
      'Payment link',
      'Mobile money',
    ]);
    expect(profileMethods(profile({ instructions: 'Pay on delivery.' }))).toEqual(['Payment instructions']);
    // Instructions alongside a real method are not listed as a separate method.
    expect(profileMethods(profile({ payment_link: 'https://x.co', instructions: 'Note' }))).toEqual(['Payment link']);
  });

  it('picks the editor to open from what the profile holds', () => {
    expect(methodFromProfile(profile({ bank_name: 'GT' }))).toBe('bank');
    expect(methodFromProfile(profile({ account_number: '1' }))).toBe('bank');
    expect(methodFromProfile(profile({ payment_link: 'https://x.co' }))).toBe('link');
    expect(methodFromProfile(profile({ mobile_money_number: '0801' }))).toBe('mobile_money');
    expect(methodFromProfile(profile())).toBe('instructions');
  });
});

describe('moving between a profile and its form', () => {
  it('turns missing values into empty fields and back into nulls', () => {
    const saved = normaliseProfile(profile({ ...BANK, payment_link: undefined, routing_number: '' }));

    expect(saved.payment_link).toBeNull();
    expect(saved.routing_number).toBeNull();
    expect(saved.bank_name).toBe('GTBank');
  });

  it('fills the form from a profile, keeping its currency and default flag', () => {
    expect(formFromProfile(profile({ currency: 'USD', is_default: false, ...BANK }))).toEqual({
      currency: 'USD',
      bank_name: 'GTBank',
      account_name: 'Ada Obi',
      account_number: '0123456789',
      routing_number: '',
      payment_link: '',
      mobile_money_number: '',
      instructions: '',
      is_default: false,
    });
  });

  it('starts a new profile in naira, as the default', () => {
    expect(EMPTY_FORM).toMatchObject({ currency: 'NGN', is_default: true });
  });
});

describe('methodsFromFields mirrors the server rule', () => {
  // The same cases as apps/api/app/domains/payments/profile_rules.py. If the
  // server's rule changes, these are the cases to update on both sides.
  it.each([
    ['complete bank', { ...BANK }, ['bank_transfer']],
    ['link', { payment_link: 'https://pay.example.com/a' }, ['payment_link']],
    ['mobile money with its name', { mobile_money_number: '0801', account_name: 'Ada' }, ['mobile_money']],
    ['instructions alone', { instructions: 'Pay on delivery' }, ['instructions']],
    ['bank and link together', { ...BANK, payment_link: 'https://pay.example.com/a' }, ['bank_transfer', 'payment_link']],
    ['bank, link and mobile money', { ...BANK, payment_link: 'https://x.co/a', mobile_money_number: '0801' }, ['bank_transfer', 'payment_link', 'mobile_money']],
    ['instructions next to a real method', { payment_link: 'https://x.co/a', instructions: 'Note' }, ['payment_link']],
  ])('%s', (_name, fields, expected) => {
    expect(methodsFromFields(profile(fields))).toEqual(expected);
  });

  it.each([
    ['bank name only', { bank_name: 'GTBank' }],
    ['account number only', { account_number: '0123456789' }],
    ['bank without an account name', { bank_name: 'GTBank', account_number: '0123456789' }],
    ['mobile money without a name', { mobile_money_number: '0801' }],
    ['a link that is not a web address', { payment_link: 'ftp://x.co/a' }],
    ['a link with no host', { payment_link: 'https://' }],
    ['a half bank section next to a good link', { bank_name: 'GTBank', payment_link: 'https://x.co/a' }],
    ['nothing at all', {}],
    ['only blank spaces', { instructions: '   ', bank_name: ' ' }],
  ])('rejects %s', (_name, fields) => {
    expect(methodsFromFields(profile(fields))).toBeNull();
  });
});
