/*
 * Payment profiles: the bank, link, mobile-money or written instructions a
 * client is shown when they come to pay. The rules here decide what counts as
 * a usable profile and what may be saved, so they are plain functions that
 * can be tested without a page.
 */

export interface PaymentProfile {
  id: string;
  workspace_id?: string;
  currency: string;
  bank_name?: string | null;
  account_name?: string | null;
  account_number?: string | null;
  routing_number?: string | null;
  payment_link?: string | null;
  mobile_money_number?: string | null;
  instructions?: string | null;
  is_default: boolean;
  is_usable?: boolean;
  methods?: string[];
  created_at?: string;
}

export interface ProfileForm {
  currency: string;
  bank_name: string;
  account_name: string;
  account_number: string;
  routing_number: string;
  payment_link: string;
  mobile_money_number: string;
  instructions: string;
  is_default: boolean;
}

export type PaymentMethod = 'bank' | 'link' | 'mobile_money' | 'instructions';

export const EMPTY_FORM: ProfileForm = {
  currency: 'NGN',
  bank_name: '',
  account_name: '',
  account_number: '',
  routing_number: '',
  payment_link: '',
  mobile_money_number: '',
  instructions: '',
  is_default: true,
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: 'Bank transfer',
  payment_link: 'Payment link',
  mobile_money: 'Mobile money',
  instructions: 'Payment instructions',
};

export function normaliseProfile(profile: PaymentProfile): PaymentProfile {
  return {
    ...profile,
    bank_name: profile.bank_name || null,
    account_name: profile.account_name || null,
    account_number: profile.account_number || null,
    routing_number: profile.routing_number || null,
    payment_link: profile.payment_link || null,
    mobile_money_number: profile.mobile_money_number || null,
    instructions: profile.instructions || null,
  };
}

export function methodFromProfile(profile: PaymentProfile): PaymentMethod {
  if (profile.bank_name || profile.account_number) return 'bank';
  if (profile.payment_link) return 'link';
  if (profile.mobile_money_number) return 'mobile_money';
  return 'instructions';
}

const clean = (value?: string | null) => (value ?? '').trim();

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * Whether a saved link is safe to send a client to.
 *
 * Reads stay permissive: a profile saved before HTTPS was required still
 * displays, and settings asks the owner to replace the link rather than
 * hiding it. Saving is strict — see validateForm.
 */
export function isSecurePaymentLink(value?: string | null): boolean {
  const link = clean(value);

  if (!link) return true;

  try {
    return new URL(link).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Which payment methods a profile offers, worked out from its fields. This
 * mirrors the server's rule (apps/api/app/domains/payments/profile_rules.py)
 * exactly, and is only a fallback: the server sends its own answer.
 *
 * Returns null when the profile cannot be shown to a client: a bank section
 * that is started but not complete, mobile money without an account name, a
 * link that is not a web address, or nothing at all.
 *
 * A bank section is "started" by a bank name or account number. An account
 * name on its own is not a bank detail: mobile money uses it too.
 */
export function methodsFromFields(profile: PaymentProfile): string[] | null {
  const bankName = clean(profile.bank_name);
  const accountName = clean(profile.account_name);
  const accountNumber = clean(profile.account_number);
  const link = clean(profile.payment_link);
  const mobile = clean(profile.mobile_money_number);
  const instructions = clean(profile.instructions);

  const bankStarted = Boolean(bankName || accountNumber);
  const bankComplete = Boolean(bankName && accountName && accountNumber);

  if (bankStarted && !bankComplete) return null;

  const mobileComplete = Boolean(mobile && accountName);

  if (mobile && !mobileComplete) return null;

  const methods: string[] = [];

  if (bankComplete) methods.push('bank_transfer');

  if (link) {
    if (!isWebUrl(link)) return null;
    methods.push('payment_link');
  }

  if (mobileComplete) methods.push('mobile_money');

  // Written instructions stand in only when there is no structured method.
  if (methods.length === 0 && instructions) methods.push('instructions');

  return methods.length > 0 ? methods : null;
}

export function profileMethods(profile: PaymentProfile): string[] {
  const methods = Array.isArray(profile.methods)
    ? profile.methods
    : (methodsFromFields(profile) ?? []);

  return methods.map((method) => PAYMENT_METHOD_LABELS[method] ?? method);
}

export function profileIsUsable(profile: PaymentProfile): boolean {
  if (typeof profile.is_usable === 'boolean') {
    return profile.is_usable;
  }

  return methodsFromFields(profile) !== null;
}

export function formFromProfile(profile: PaymentProfile): ProfileForm {
  return {
    currency: profile.currency,
    bank_name: profile.bank_name || '',
    account_name: profile.account_name || '',
    account_number: profile.account_number || '',
    routing_number: profile.routing_number || '',
    payment_link: profile.payment_link || '',
    mobile_money_number: profile.mobile_money_number || '',
    instructions: profile.instructions || '',
    is_default: profile.is_default,
  };
}

export function formToPayload(form: ProfileForm, method: PaymentMethod) {
  return {
    currency: form.currency,
    bank_name: method === 'bank' ? form.bank_name.trim() || null : null,
    account_name:
      method === 'bank' || method === 'mobile_money'
        ? form.account_name.trim() || null
        : null,
    account_number:
      method === 'bank' ? form.account_number.trim() || null : null,
    routing_number:
      method === 'bank' ? form.routing_number.trim() || null : null,
    payment_link: method === 'link' ? form.payment_link.trim() || null : null,
    mobile_money_number:
      method === 'mobile_money'
        ? form.mobile_money_number.trim() || null
        : null,
    instructions: form.instructions.trim() || null,
    is_default: form.is_default,
  };
}

export function validateForm(
  form: ProfileForm,
  method: PaymentMethod,
): string | null {
  if (method === 'bank') {
    if (
      !form.bank_name.trim() ||
      !form.account_name.trim() ||
      !form.account_number.trim()
    ) {
      return 'Enter the bank name, account name and account number.';
    }
  }

  if (method === 'link') {
    if (!form.payment_link.trim()) {
      return 'Enter the payment link your clients should use.';
    }

    try {
      const url = new URL(form.payment_link.trim());

      if (url.protocol !== 'https:') {
        return 'The payment link must use HTTPS.';
      }
    } catch {
      return 'Enter a payment link beginning with https://.';
    }
  }

  if (method === 'mobile_money') {
    if (
      !form.mobile_money_number.trim() ||
      !form.account_name.trim()
    ) {
      return 'Enter the mobile money number and the account name.';
    }
  }

  if (method === 'instructions' && !form.instructions.trim()) {
    return 'Enter the payment instructions your clients should follow.';
  }

  return null;
}
