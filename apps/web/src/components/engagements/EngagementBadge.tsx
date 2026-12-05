import { Briefcase } from '@phosphor-icons/react/ssr';

import { cn } from '@/lib/cn';

/*
 * Engagements wear grape, so the layer above invoices is recognisable at a
 * glance. Grape marks the engagement itself (its icon and its state). It is
 * not a status colour: paid, due soon, late and the rest keep their own
 * tokens. See DESIGN.md 4.1.
 */

export function EngagementIcon({
  size = 'md',
  className,
}: {
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-btn',
        'border-brut-thin border-ink bg-grape text-on-grape shadow-brut-sm',
        size === 'sm' ? 'h-8 w-8' : 'h-10 w-10',
        className,
      )}
    >
      <Briefcase weight="bold" className={size === 'sm' ? 'h-4 w-4' : 'h-5 w-5'} />
    </span>
  );
}

/** The engagement's own state, shown as text so it never depends on colour alone. */
export function EngagementStatusChip({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full',
        'border-brut-thin border-ink bg-grape-tint px-2.5 py-0.5',
        'text-caption font-bold uppercase text-grape-ink',
        className,
      )}
    >
      {status.replace(/_/g, ' ')}
    </span>
  );
}
