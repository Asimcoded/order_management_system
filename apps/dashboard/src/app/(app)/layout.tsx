'use client';

import { Button, Select, cn } from '@brewops/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { LowStockAlert } from '@/components/low-stock-alert';
import { Spinner } from '@/components/no-access';
import { useAuth } from '@/lib/auth';
import { FULL_SCREEN, navFor } from '@/lib/nav';

/** Signed-in shell: permission-aware navigation, outlet switcher and sign-out (TASKS P1-14). */
export default function AppLayout({ children }: { children: ReactNode }) {
  const { status, me, outletId, selectOutlet, logout, logoutEverywhere, host } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'signedOut') router.replace('/login');
  }, [status, router]);

  if (status !== 'signedIn' || !me) return <Spinner />;
  if (FULL_SCREEN.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return <main className="min-h-dvh">{children}</main>;
  }
  const nav = navFor(me);

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="flex flex-col gap-4 border-b border-border bg-card p-4 md:w-64 md:border-r md:border-b-0">
        <div>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {me.user.isPlatform ? 'Platform' : 'Café'}
          </p>
          <p className="font-semibold">{me.tenant?.name ?? host?.tenant?.name ?? 'BrewOps'}</p>
        </div>

        {!me.user.isPlatform && me.outlets.length > 0 && (
          <Select
            aria-label="Outlet"
            value={outletId ?? ''}
            disabled={!!me.lockedOutletId || me.outlets.length < 2}
            onChange={(e) => void selectOutlet(e.target.value)}
          >
            {me.outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        )}

        <nav className="flex flex-row flex-wrap gap-1 md:flex-col" aria-label="Main">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'rounded-lg px-3 py-2 text-sm hover:bg-muted',
                pathname.startsWith(item.href) && 'bg-muted font-medium',
              )}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-4 text-sm">
          <p className="truncate font-medium" data-testid="current-user">
            {me.user.name}
          </p>
          {me.lockedOutletId && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void logout().then(() => router.replace('/pin'))}
            >
              Switch user
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => void logout()}>
            Sign out
          </Button>
          {!me.lockedOutletId && (
            <Button variant="ghost" size="sm" onClick={() => void logoutEverywhere()}>
              Sign out on all devices
            </Button>
          )}
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        {me.permissions.includes('stock.receive_alerts') && <LowStockAlert />}
        {children}
      </main>
    </div>
  );
}
