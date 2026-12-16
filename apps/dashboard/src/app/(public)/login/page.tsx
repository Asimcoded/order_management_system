'use client';

import { Alert, Button, Card, CardContent, Field, Input } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { homeFor } from '@/lib/nav';

export default function LoginPage() {
  const { login, status, me, notice, host } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const device = useQuery({
    queryKey: ['pos-device'],
    queryFn: () => api<{ name: string }>('/auth/device'),
    enabled: host?.hostKind === 'tenant',
    retry: false,
  });

  useEffect(() => {
    if (status === 'signedIn' && me) router.replace(homeFor(me));
  }, [status, me, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await login(String(form.get('email')), String(form.get('password')));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
      {notice && <Alert tone="neutral">{notice}</Alert>}
      <Card>
        <CardContent className="pt-6">
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <Field label="Email" htmlFor="email">
              <Input id="email" name="email" type="email" autoComplete="username" required />
            </Field>
            <Field label="Password" htmlFor="password">
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </CardContent>
      </Card>
      <div className="flex justify-between text-sm">
        <Link href="/forgot-password" className="text-primary hover:underline">
          Forgot password?
        </Link>
        {device.data && (
          <Link href="/pin" className="text-primary hover:underline">
            PIN pad ({device.data.name})
          </Link>
        )}
      </div>
    </>
  );
}
