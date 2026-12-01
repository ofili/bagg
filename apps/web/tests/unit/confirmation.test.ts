import { describe, expect, it } from 'vitest';

import { confirmationLabel } from '@/lib/confirmation';

describe('confirmationLabel', () => {
  it.each([
    ['issuer_manual', 'issuer confirmation'],
    ['issuer_claim_review', 'issuer claim review'],
    ['webhook_paystack', 'Paystack webhook'],
    ['legacy', 'legacy record'],
  ])('names %s as "%s"', (source, label) => {
    expect(confirmationLabel(source)).toBe(label);
  });

  it('never invents a source: unknown or missing values read as a generic recorded payment', () => {
    expect(confirmationLabel('client_said_so')).toBe('recorded payment');
    expect(confirmationLabel(null)).toBe('recorded payment');
    expect(confirmationLabel(undefined)).toBe('recorded payment');
    expect(confirmationLabel('')).toBe('recorded payment');
  });
});
