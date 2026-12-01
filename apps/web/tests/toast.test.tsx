import { describe, it, expect, vi } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { ToastProvider, useToast } from '@/components/ui/Toast';

function Trigger({ onAction }: { onAction?: () => void }) {
  const { toast } = useToast();
  return (
    <>
      <button onClick={() => toast({ title: 'Invoice INV-1 issued', action: onAction ? { label: 'Send to client', onClick: onAction } : undefined })}>ok</button>
      <button onClick={() => toast({ tone: 'error', title: 'Boom' })}>err</button>
    </>
  );
}

describe('Toast', () => {
  it('shows, announces politely, and auto-dismisses', () => {
    vi.useFakeTimers();
    render(<ToastProvider><Trigger /></ToastProvider>);
    fireEvent.click(screen.getByText('ok'));
    expect(screen.getByRole('status').textContent).toContain('Invoice INV-1 issued');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByRole('status')).toBeNull();
    vi.useRealTimers();
  });

  it('errors use role=alert and last longer than a success', () => {
    vi.useFakeTimers();
    render(<ToastProvider><Trigger /></ToastProvider>);
    fireEvent.click(screen.getByText('err'));
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByRole('alert')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.queryByRole('alert')).toBeNull();
    vi.useRealTimers();
  });

  it('action runs once and dismisses the toast; pausing on hover holds it open', () => {
    vi.useFakeTimers();
    const onAction = vi.fn();
    render(<ToastProvider><Trigger onAction={onAction} /></ToastProvider>);
    fireEvent.click(screen.getByText('ok'));
    const card = screen.getByRole('status');
    fireEvent.mouseEnter(card);
    act(() => { vi.advanceTimersByTime(20000); });
    expect(screen.queryByRole('status')).toBeTruthy(); // paused
    fireEvent.click(screen.getByText('Send to client'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    vi.useRealTimers();
  });

  it('keeps at most 3 toasts', () => {
    render(<ToastProvider><Trigger /></ToastProvider>);
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByText('ok'));
    expect(screen.getAllByRole('status').length).toBe(3);
  });

  it('useToast outside a provider is a safe no-op', () => {
    render(<Trigger />);
    expect(() => fireEvent.click(screen.getByText('ok'))).not.toThrow();
  });
});
