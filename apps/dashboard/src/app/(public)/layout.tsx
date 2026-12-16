'use client';

import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';

/** Centered layout for sign-in screens, branded with the café's name. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  const { host } = useAuth();
  const brand =
    host?.hostKind === 'platform' ? 'BrewOps platform' : (host?.tenant?.name ?? 'BrewOps');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6 py-10">
      <p className="text-sm font-medium text-muted-foreground">{brand}</p>
      {host?.hostKind === 'root' ? (
        <p className="text-sm text-muted-foreground">
          Open your café’s own address (for example <strong>yourcafe.brewops.in</strong>) to sign
          in.
        </p>
      ) : (
        children
      )}
    </main>
  );
}
