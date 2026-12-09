import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';

import { cn } from '@/lib/cn';

export interface BackLinkProps {
  /** The parent screen this one belongs to. */
  href: string;
  /**
   * The parent's name as a noun, such as "Invoices" or "Clients". The arrow
   * already says "back", so do not write "Back to" or "All".
   */
  label: string;
  className?: string;
}

/**
 * The one way a page returns to its parent.
 *
 * A quiet text link rather than a bordered button, so it never competes with
 * the page's real actions. It is as tall as a touch target but only as wide as
 * its label, so on a phone it takes one short line and never the full width.
 * The negative left margin keeps the arrow aligned with the page content while
 * the tappable area extends past it.
 */
export function BackLink({ href, label, className }: BackLinkProps) {
  return (
    <Link
      href={href}
      aria-label={`Back to ${label}`}
      className={cn(
        'group -ml-2 inline-flex min-h-11 max-w-full items-center gap-0.5 rounded-input pl-1.5 pr-3',
        'text-body font-bold text-text-soft transition-colors hover:text-ink',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink',
        className,
      )}
    >
      <ChevronLeft
        aria-hidden
        className="h-5 w-5 shrink-0 transition-transform group-hover:-translate-x-0.5"
      />
      <span className="truncate">{label}</span>
    </Link>
  );
}
