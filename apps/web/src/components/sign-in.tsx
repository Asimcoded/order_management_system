'use client';

import type { CustomerDto } from '@brewops/shared';
import { Alert, Button, Checkbox, Field, Input } from '@brewops/ui';
import { Dialog } from '@brewops/ui/dialog';
import { useState } from 'react';
import { api } from '../lib/api';

/** Phone number → SMS code → signed in on this phone (TASKS P5-01). No passwords. */
export function SignIn({
  onClose,
  onSignedIn,
}: {
  onClose: () => void;
  onSignedIn: (customer: CustomerDto) => void;
}) {
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(async () => {
      await api('/customer/otp', { body: { phone } });
      setCode('');
      setSent(true);
    });
  const verify = () =>
    run(async () => {
      onSignedIn(
        await api<CustomerDto>('/customer/sign-in', { body: { phone, code, consent, marketing } }),
      );
    });

  return (
    <Dialog open onClose={onClose} title={sent ? 'Enter the code' : 'Sign in'}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void (sent ? verify() : send());
        }}
      >
        {sent ? (
          <>
            <Field label={`6-digit code sent to ${phone}`} htmlFor="otp">
              <Input
                id="otp"
                key="otp"
                autoFocus
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                className="h-14 text-center font-mono text-2xl tracking-[0.4em]"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" size="lg" disabled={busy || code.length !== 6}>
              Sign in
            </Button>
            <div className="flex justify-between">
              <Button variant="ghost" disabled={busy} onClick={() => setSent(false)}>
                Change number
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => void send()}>
                Send again
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">
              See your past orders and order again in a few taps.
            </p>
            <Field label="Mobile number" htmlFor="otp-phone">
              <Input
                id="otp-phone"
                autoFocus
                required
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                className="text-base"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </Field>
            <label className="flex min-h-11 items-center gap-3">
              <Checkbox
                required
                className="size-5 shrink-0"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              Keep my number to sign me in and text me about my orders
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <Checkbox
                className="size-5 shrink-0"
                checked={marketing}
                onChange={(e) => setMarketing(e.target.checked)}
              />
              Also send me offers (optional)
            </label>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" size="lg" disabled={busy}>
              Text me a code
            </Button>
          </>
        )}
      </form>
    </Dialog>
  );
}
