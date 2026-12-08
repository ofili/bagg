import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

type HeaderActionProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** "button" draws the bordered header square; "ghost" leaves just the icon. */
  variant?: 'button' | 'ghost';
};

export function HeaderAction({
  children,
  className,
  type = 'button',
  variant = 'button',
  ...props
}: HeaderActionProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-btn',
        'text-ink transition-colors hover:bg-surface-tint',
        'focus-visible:outline-none focus-visible:ring-2',
        'focus-visible:ring-mango focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'ghost'
          ? 'h-11 w-11 border border-transparent bg-transparent'
          : 'h-10 w-10 border-brut border-ink bg-surface',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
