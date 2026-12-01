import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider, useToast, type ToastOptions } from '@/components/ui/Toast';

function Trigger({ options }: { options?: ToastOptions }) {
  const { toast } = useToast();
  return (
    <button onClick={() => toast(options ?? { title: 'Invoice INV-1 issued' })} type="button">
      raise
    </button>
  );
}

const raise = (options?: ToastOptions) => {
  render(
    <ToastProvider>
      <Trigger options={options} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText('raise'));
};

describe('Toast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('announces a success politely and clears itself', () => {
    raise({ title: 'Draft saved', description: 'You can keep editing it.' });

    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Draft saved');
    expect(toast).toHaveTextContent('You can keep editing it.');

    act(() => void vi.advanceTimersByTime(4600));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('interrupts for an error, and keeps it up longer', () => {
    raise({ tone: 'error', title: 'Could not send' });

    expect(screen.getByRole('alert')).toHaveTextContent('Could not send');

    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(3100));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('gives a toast with a next step more time to be read', () => {
    raise({ title: 'Invoice issued', action: { label: 'Send to client', onClick: () => {} } });

    act(() => void vi.advanceTimersByTime(6000));
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('runs the action once and then dismisses the toast', () => {
    const onClick = vi.fn();
    raise({ title: 'Invoice issued', action: { label: 'Send to client', onClick } });

    fireEvent.click(screen.getByRole('button', { name: 'Send to client' }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('can offer a link as the next step', () => {
    raise({ title: 'Quote created', action: { label: 'Open quote', href: '/quotes/q-1' } });

    expect(screen.getByRole('link', { name: 'Open quote' })).toHaveAttribute('href', '/quotes/q-1');
  });

  it('stays while the pointer is over it, and carries on when it leaves', () => {
    raise();
    const toast = screen.getByRole('status');

    fireEvent.mouseEnter(toast);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.mouseLeave(toast);
    act(() => void vi.advanceTimersByTime(4600));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('stays while keyboard focus is inside it', () => {
    raise({ title: 'Invoice issued', action: { label: 'Send to client', onClick: () => {} } });

    fireEvent.focus(screen.getByRole('button', { name: 'Send to client' }));
    act(() => void vi.advanceTimersByTime(60_000));

    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('never disappears on its own with duration 0, but can be dismissed by hand', () => {
    raise({ title: 'Read me', duration: 0 });

    act(() => void vi.advanceTimersByTime(600_000));
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows at most three at once, dropping the oldest', () => {
    raise({ title: 'Saved' });
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByText('raise'));

    expect(screen.getAllByRole('status')).toHaveLength(3);
  });

  it('is a safe no-op when used outside a provider, so a page never crashes over a toast', () => {
    render(<Trigger />);
    expect(() => fireEvent.click(screen.getByText('raise'))).not.toThrow();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
