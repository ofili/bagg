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
        <nav
            aria-label="Documents"
            className={cn('flex gap-2 border-b border-line sm:gap-6', className)}
        >
            {TABS.map((t) => {
                const active = pathname === t.href || pathname.startsWith(t.href + '/');
                return (
                    <Link
                        key={t.href}
                        href={t.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                            '-mb-px flex min-h-11 flex-1 items-center justify-center border-b-2 px-1 text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mango sm:flex-none sm:px-2',
                            active
                                ? 'border-ink font-extrabold text-ink'
                                : 'border-transparent font-medium text-text-soft hover:border-line hover:text-ink',
                        )}
                    >
                        {t.label}
                    </Link>
                );
            })}
        </nav>
    );
}
