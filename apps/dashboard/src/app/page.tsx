'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Spinner } from '@/components/no-access';
import { useAuth } from '@/lib/auth';
import { homeFor } from '@/lib/nav';

/** Sends signed-in staff to their first screen, everyone else to sign-in. */
export default function Index() {
  const { status, me } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signedIn' && me) router.replace(homeFor(me));
    if (status === 'signedOut') router.replace('/login');
  }, [status, me, router]);
  return <Spinner />;
}
