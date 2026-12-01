'use client';

/*
 * Switcher for the four "Money" views. The tab bar and the sidebar each
 * have one "Money" entry, so this is how people move between invoices,
 * quotes, receipts and recurring schedules on every screen size. Put
 * <DocTabs /> directly under the page header on those four list pages.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { MONEY_TABS as TABS } from '@/components/mobile/navItems';
import { cn } from '@/lib/cn';

export function DocTabs({ className = '' }: { className?: string }) {
    const pathname = usePathname();
    return (
        <nav aria-label="Documents" className={cn('flex gap-1.5 sm:w-fit', className)}>
            {TABS.map((t) => {
                const active = pathname === t.href || pathname.startsWith(t.href + '/');
                return (
                    <Link
                        key={t.href}
                        href={t.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                            'flex min-h-11 flex-1 items-center justify-center rounded-full border-brut-thin border-ink text-body sm:flex-none sm:px-5',
                            active ? 'bg-sun font-extrabold text-on-sun' : 'bg-surface font-medium text-text-soft',
                        )}
                    >
                        {t.label}
                    </Link>
                );
            })}
        </nav>
    );
}
