'use client';

import { passwordSchema } from '@brewops/shared';
import { Alert, Button, Card, CardContent, Field, Input } from '@brewops/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { errorMessage, post } from '@/lib/api';

/** Shared by /reset-password and /accept-invite: both links carry a single-use token. */
export function SetPasswordForm({ title, done }: { title: string; done: string }) {
  const token = useSearchParams().get('token') ?? '';
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password'));
    const check = passwordSchema.safeParse(password);
    if (!check.success) return setError(check.error.issues[0]!.message);
    if (password !== form.get('confirm')) return setError('The two passwords don’t match');
    setError(null);
    try {
      await post('/auth/set-password', { token, password });
      setFinished(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <Card>
        <CardContent className="pt-6">
          {finished ? (
            <div className="flex flex-col gap-4">
              <Alert tone="success">{done}</Alert>
              <Link href="/login" className="text-sm text-primary hover:underline">
                Sign in
              </Link>
            </div>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <Field label="New password" htmlFor="password" hint="At least 10 characters">
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                />
              </Field>
              <Field label="Repeat password" htmlFor="confirm">
                <Input
                  id="confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                />
              </Field>
              {error && <Alert>{error}</Alert>}
              <Button type="submit" size="lg" disabled={!token}>
                Save password
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </>
  );
}
