'use client';

import { cn } from '@brewops/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Gate } from '@/components/no-access';
import { useAuth } from '@/lib/auth';

const TABS = [
  { href: '/stock', label: 'Live stock', permission: 'stock.view_live' },
  { href: '/stock/ingredients', label: 'Ingredients', permission: 'inventory.view' },
  { href: '/stock/recipes', label: 'Recipes', permission: 'inventory.view' },
  { href: '/stock/purchasing', label: 'Purchasing', permission: 'inventory.purchase_orders' },
  { href: '/stock/count', label: 'Stock count', permission: 'inventory.adjust_stock' },
  { href: '/stock/transfers', label: 'Transfers', permission: 'inventory.adjust_stock' },
  { href: '/stock/report', label: 'Usage report', permission: 'reports.inventory' },
];

export default function StockLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { can } = useAuth();
  const tabs = TABS.filter((tab) => can(tab.permission));
  const current = TABS.find((tab) => tab.href === path) ?? TABS[0]!;
  return (
    <Gate permission={current.permission}>
      <nav
        aria-label="Stock sections"
        className="mb-6 flex gap-1 overflow-x-auto border-b border-border"
      >
        {tabs.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={path === tab.href ? 'page' : undefined}
            className={cn(
              'border-b-2 px-4 py-2 text-sm font-medium whitespace-nowrap',
              path === tab.href
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </Gate>
  );
}
