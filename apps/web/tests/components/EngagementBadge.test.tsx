import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EngagementIcon, EngagementStatusChip } from '@/components/engagements/EngagementBadge';

describe('EngagementStatusChip', () => {
  it('writes the state out as text, so it never depends on colour alone', () => {
    render(<EngagementStatusChip status="active" />);
    expect(screen.getByText('active')).toBeInTheDocument();
  });

  it('turns machine states into readable words', () => {
    render(<EngagementStatusChip status="awaiting_client_approval" />);
    expect(screen.getByText('awaiting client approval')).toBeInTheDocument();
  });

  it('uses grape text on the grape tint, never ink on a coloured fill', () => {
    render(<EngagementStatusChip status="active" />);
    const chip = screen.getByText('active');

    expect(chip).toHaveClass('bg-grape-tint', 'text-grape-ink');
    expect(chip).not.toHaveClass('text-ink');
  });

  it('accepts extra classes without losing its own', () => {
    render(<EngagementStatusChip status="active" className="ml-2" />);
    expect(screen.getByText('active')).toHaveClass('ml-2', 'bg-grape-tint');
  });
});

describe('EngagementIcon', () => {
  it('is decorative: hidden from assistive technology', () => {
    const { container } = render(<EngagementIcon />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('is a grape tile with white (on-grape) artwork', () => {
    const { container } = render(<EngagementIcon />);
    expect(container.firstElementChild).toHaveClass('bg-grape', 'text-on-grape');
  });

  it('comes in two sizes', () => {
    const { container, rerender } = render(<EngagementIcon />);
    expect(container.firstElementChild).toHaveClass('h-10', 'w-10');

    rerender(<EngagementIcon size="sm" />);
    expect(container.firstElementChild).toHaveClass('h-8', 'w-8');
  });
});
