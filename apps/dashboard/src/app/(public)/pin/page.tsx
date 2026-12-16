'use client';

import type { PinUserDto } from '@brewops/shared';
import { Alert, Button, Card, CardContent, cn } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/no-access';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { homeFor } from '@/lib/nav';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;

/** POS quick sign-in: pick your name, type your PIN. Only on registered devices (TASKS P1-04). */
export default function PinPage() {
  const { pinLogin, status, me } = useAuth();
  const router = useRouter();
  const [user, setUser] = useState<PinUserDto | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const users = useQuery({
    queryKey: ['pin-users'],
    queryFn: () => api<PinUserDto[]>('/auth/pin-users'),
    retry: false,
  });

  useEffect(() => {
    if (status === 'signedIn' && me) router.replace(homeFor(me));
  }, [status, me, router]);

  async function submit(value: string) {
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      await pinLogin(user.id, value);
    } catch (err) {
      setError(errorMessage(err));
      setPin('');
      void users.refetch();
    } finally {
      setBusy(false);
    }
  }

  function press(key: (typeof KEYS)[number]) {
    if (key === 'clear') return setPin('');
    if (key === 'back') return setPin((p) => p.slice(0, -1));
    setPin((p) => (p.length < 6 ? p + key : p));
  }

  if (users.isLoading) return <Spinner />;
  if (users.error) return <Alert>{errorMessage(users.error)}</Alert>;

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">
        {user ? `Hi ${user.name}` : 'Who’s working?'}
      </h1>
      {!user ? (
        <div className="grid grid-cols-2 gap-3">
          {users.data?.map((u) => (
            <Button
              key={u.id}
              size="lg"
              variant="outline"
              disabled={u.locked}
              onClick={() => {
                setUser(u);
                setPin('');
                setError(null);
              }}
            >
              {u.name}
              {u.locked && ' (locked)'}
            </Button>
          ))}
          {!users.data?.length && (
            <p className="col-span-2 text-sm text-muted-foreground">
              No staff with a PIN for this outlet yet.
            </p>
          )}
        </div>
      ) : (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <div className="flex justify-center gap-3" aria-label={`${pin.length} digits entered`}>
              {Array.from({ length: 6 }, (_, i) => (
                <span
                  key={i}
                  className={cn(
                    'size-3.5 rounded-full border border-border',
                    i < pin.length && 'bg-primary',
                  )}
                />
              ))}
            </div>
            {error && <Alert>{error}</Alert>}
            <div className="grid grid-cols-3 gap-3">
              {KEYS.map((key) => (
                <Button
                  key={key}
                  size="lg"
                  variant={key === 'clear' || key === 'back' ? 'ghost' : 'secondary'}
                  disabled={busy}
                  onClick={() => press(key)}
                  aria-label={key === 'back' ? 'Delete' : key === 'clear' ? 'Clear' : key}
                >
                  {key === 'back' ? '⌫' : key === 'clear' ? 'C' : key}
                </Button>
              ))}
            </div>
            <Button size="lg" disabled={busy || pin.length < 4} onClick={() => submit(pin)}>
              Sign in
            </Button>
            <Button variant="ghost" onClick={() => setUser(null)}>
              Not {user.name}?
            </Button>
          </CardContent>
        </Card>
      )}
    </>
  );
}
