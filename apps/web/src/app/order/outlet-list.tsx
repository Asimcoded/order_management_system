'use client';

import type { PublicOutletDto } from '@brewops/shared';
import { Alert, Button } from '@brewops/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useApi } from '../../lib/api';

/** Pick a branch; a café with one outlet goes straight to its menu. */
export function OutletList() {
  const router = useRouter();
  const { data, error, reload } = useApi<PublicOutletDto[]>('/outlets');
  const only = data?.length === 1 ? data[0]!.slug : null;
  useEffect(() => {
    if (only) router.replace(`/${only}`);
  }, [only, router]);

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-10">
      <h1 className="text-3xl font-semibold tracking-tight">Order for pickup</h1>
      {error ? (
        <>
          <Alert>{error.message}</Alert>
          <Button onClick={reload}>Try again</Button>
        </>
      ) : !data || only ? (
        <p role="status" className="text-muted-foreground">
          Loading…
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {data.map((o) => (
            <li key={o.slug}>
              <Link href={`/${o.slug}`} className="block py-4">
                <span className="text-lg font-medium underline underline-offset-4">{o.name}</span>
                <span className="block text-sm text-muted-foreground">{o.address}</span>
                <span className="block text-sm">
                  {o.open ? 'Open now' : `Closed${o.opensAt ? `, opens ${o.opensAt}` : ''}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
