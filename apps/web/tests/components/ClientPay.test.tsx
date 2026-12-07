import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ClientPayView, type ClientPayProps } from '@/components/mobile/ClientPay';

/*
 * "Past due" is the API's answer, not the browser's.
 *
 * The invoice carries effective_status, computed once by invoice_is_overdue
 * against the server's calendar day. Recomputing it here from due_date gave
 * a second answer that disagreed for part of every day, so these tests pin
 * the badge to the server's verdict and nothing else.
 */

function props(overrides: Partial<ClientPayProps> = {}): ClientPayProps {
  return {
    invoiceNumber: 'INV-0042',
    currency: 'NGN',
    dueDate: '2026-11-30',
    status: 'sent',
    effectiveStatus: 'sent',
    payableMinor: 1_000_000,
    paidMinor: 0,
    remainingMinor: 1_000_000,
    paymentDetails: <p>Bank transfer</p>,
    onClaim: () => {},
    ...overrides,
  };
}

describe('ClientPayView lateness', () => {
  it('shows Past due when the server marked the invoice overdue', () => {
    // The due date is in the future on purpose: the badge must follow the
    // server, so even a future date shows when the API says overdue.
    render(<ClientPayView {...props({ effectiveStatus: 'overdue' })} />);

    expect(screen.getByText('Past due')).toBeInTheDocument();
  });

  it('does not infer Past due from the due date alone', () => {
    render(
      <ClientPayView
        {...props({ effectiveStatus: 'sent', dueDate: '2020-01-01' })}
      />,
    );

    expect(screen.queryByText('Past due')).not.toBeInTheDocument();
  });

  it('hides Past due once the invoice is paid', () => {
    render(
      <ClientPayView
        {...props({
          effectiveStatus: 'overdue',
          status: 'paid',
          paidMinor: 1_000_000,
          remainingMinor: 0,
        })}
      />,
    );

    expect(screen.queryByText('Past due')).not.toBeInTheDocument();
    expect(screen.getByText('paid. thank you!')).toBeInTheDocument();
  });

  it('still shows the due date it was given', () => {
    render(<ClientPayView {...props({ dueDate: '2026-11-30' })} />);

    expect(screen.getByText('Due 30 Nov 2026')).toBeInTheDocument();
  });
});
