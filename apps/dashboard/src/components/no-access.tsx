'use client';

import { Card, CardContent, CardHeader, CardTitle, buttonVariants } from '@brewops/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { homeFor } from '@/lib/nav';

export function NoAccess() {
  const { me } = useAuth();
  return (
    <Card className="mx-auto mt-10 max-w-md" data-testid="no-access">
      <CardHeader>
        <CardTitle>No access</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm text-muted-foreground">
        <p>Your role doesn’t include this screen. Ask your manager if you need it.</p>
        {me && (
          <Link href={homeFor(me)} className={buttonVariants({ variant: 'outline' })}>
            Go to my screens
          </Link>
        )}
      </CardContent>
    </Card>
  );
}

/** Shows the page only with the permission; otherwise a "no access" card (TC-E2E-01). */
export function Gate({ permission, children }: { permission: string; children: ReactNode }) {
  const { can } = useAuth();
  return can(permission) ? children : <NoAccess />;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-sm text-muted-foreground">
      <span className="size-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
      {label}
    </div>
  );
}
