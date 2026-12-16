'use client';

import { Alert, Button, Card, CardContent, Field, Input } from '@brewops/ui';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { errorMessage, post } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      await post('/auth/forgot-password', {
        email: new FormData(event.currentTarget).get('email'),
      });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Reset your password</h1>
      <Card>
        <CardContent className="pt-6">
          {sent ? (
            <Alert tone="success">
              If that email belongs to an account here, a reset link is on its way. It works for 30
              minutes.
            </Alert>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <Field label="Email" htmlFor="email">
                <Input id="email" name="email" type="email" required />
              </Field>
              {error && <Alert>{error}</Alert>}
              <Button type="submit" size="lg">
                Send reset link
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
      <Link href="/login" className="text-sm text-primary hover:underline">
        Back to sign in
      </Link>
    </>
  );
}
