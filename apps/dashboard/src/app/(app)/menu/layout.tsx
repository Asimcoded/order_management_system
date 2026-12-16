'use client';

import { cn } from '@brewops/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Gate } from '@/components/no-access';

const TABS = [
  { href: '/menu', label: 'Items' },
  { href: '/menu/add-ons', label: 'Add-ons' },
  { href: '/menu/tax-classes', label: 'Tax classes' },
];

export default function MenuLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <Gate permission="menu.view">
      <nav aria-label="Menu sections" className="mb-6 flex gap-1 border-b border-border">
        {TABS.map((tab) => {
          const active =
            tab.href === '/menu'
              ? path === '/menu' || path.startsWith('/menu/items')
              : path.startsWith(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
                active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </Gate>
  );
}
