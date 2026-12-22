'use client';

import {
  MAX_LINE_QUANTITY,
  formatINR,
  type CustomerDto,
  type PublicMenuDto,
  type PublicOrderDto,
  type PublicQuoteDto,
} from '@brewops/shared';
import { Alert, Button, Checkbox, Field, Input, cn } from '@brewops/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, api, useApi } from '../lib/api';
import type { useCart } from '../lib/cart';
import { payOnline } from '../lib/pay';
import { Stepper } from './bits';
import { SignIn } from './sign-in';

/**
 * The same attempt keeps its key, also after a reload or a lost answer, so pressing the button
 * twice can never make two orders. Any change to the order is a new attempt.
 */
function idempotencyKey(body: object): string {
  const text = JSON.stringify(body);
  try {
    const last = JSON.parse(sessionStorage.getItem('brewops:attempt') ?? 'null') as {
      text: string;
      key: string;
    } | null;
    if (last?.text === text) return last.key;
    const key = crypto.randomUUID();
    sessionStorage.setItem('brewops:attempt', JSON.stringify({ text, key }));
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

export function Checkout({
  menu,
  cart,
  closed,
  table,
  backHref,
  reloadMenu,
}: {
  menu: PublicMenuDto;
  cart: ReturnType<typeof useCart>;
  closed: string | null;
  table: { code: string; name: string } | null;
  backHref: string;
  reloadMenu: () => void;
}) {
  const router = useRouter();
  const account = useApi<{ customer: CustomerDto | null }>('/customer');
  const customer = account.data?.customer ?? null;
  const [signingIn, setSigningIn] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [notes, setNotes] = useState('');
  const [payment, setPayment] = useState<'ONLINE' | 'COUNTER'>(table ? 'COUNTER' : 'ONLINE');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownName = name ?? customer?.name ?? '';

  const lines = cart.lines.map((l) => ({
    menuItemId: l.menuItemId,
    variantId: l.variantId,
    modifierIds: l.modifierIds,
    quantity: l.quantity,
  }));
  const quoteKey = JSON.stringify(lines);
  const quote = useQuote(
    { outlet: menu.outlet.slug, channel: table ? 'TABLE' : 'ONLINE' },
    quoteKey,
    cart.blocked,
    menu.generatedAt,
  );

  const submit = async () => {
    if (!quote.data) return;
    setBusy(true);
    setError(null);
    const body = {
      outlet: menu.outlet.slug,
      tableCode: table?.code ?? null,
      lines: cart.lines.map((l, i) => ({ ...lines[i], notes: l.notes || null })),
      name: shownName,
      phone: customer ? null : phone.trim() || null,
      consent,
      notes: notes || null,
      payment,
      expectedTotalPaise: quote.data.totalPaise,
    };
    try {
      const order = await api<PublicOrderDto>('/orders', {
        body,
        headers: { 'Idempotency-Key': idempotencyKey(body) },
      });
      if (order.checkout) {
        // Paid or not: the tracker shows it, with a button to pay if the window was closed
        await payOnline(order.token, order.checkout).catch(() => false);
      }
      sessionStorage.removeItem('brewops:attempt');
      router.replace(`/track/${order.token}`);
      cart.clear();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        reloadMenu();
        quote.reload();
      }
      setBusy(false);
    }
  };

  const needsPhone = !table && !customer;
  const total = quote.data ? formatINR(quote.data.totalPaise) : '';
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-8 px-4 pt-4 pb-12">
      <header>
        <Link href={backHref} className="inline-flex min-h-11 items-center underline">
          Back to the menu
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Your order</h1>
        <p className="mt-1 text-muted-foreground">
          {table ? `${menu.outlet.name}, ${table.name}` : `Pickup at ${menu.outlet.name}`}
        </p>
      </header>

      <section aria-label="Items">
        <ul className="divide-y divide-border">
          {cart.lines.map((line) => (
            <li key={`${line.index}-${line.menuItemId}`} className="flex items-start gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{line.name}</p>
                {line.modifierNames.length > 0 && (
                  <p className="text-sm text-muted-foreground">{line.modifierNames.join(', ')}</p>
                )}
                {line.notes && <p className="text-sm text-muted-foreground">“{line.notes}”</p>}
                {line.problem ? (
                  <p className="text-sm font-medium text-danger">{line.problem}. Remove it.</p>
                ) : (
                  <p className="text-sm tabular-nums">
                    {formatINR(line.unitPricePaise * line.quantity)}
                  </p>
                )}
              </div>
              {line.problem ? (
                <Button
                  variant="outline"
                  aria-label={`Remove ${line.name}`}
                  onClick={() => cart.setQuantity(line.index, 0)}
                >
                  Remove
                </Button>
              ) : (
                <Stepper
                  label={line.name}
                  value={line.quantity}
                  max={MAX_LINE_QUANTITY}
                  onChange={(q) => cart.setQuantity(line.index, q)}
                />
              )}
            </li>
          ))}
        </ul>
        {quote.data && (
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 border-t border-border pt-3 tabular-nums">
            <dt>Items</dt>
            <dd className="text-right">{formatINR(quote.data.subtotalPaise)}</dd>
            {quote.data.taxPaise > 0 && (
              <>
                <dt>{quote.data.pricesIncludeTax ? 'GST, included' : 'GST'}</dt>
                <dd className="text-right">{formatINR(quote.data.taxPaise)}</dd>
              </>
            )}
            {quote.data.roundOffPaise !== 0 && (
              <>
                <dt>Rounding</dt>
                <dd className="text-right">{formatINR(quote.data.roundOffPaise)}</dd>
              </>
            )}
            <dt className="text-lg font-semibold">To pay</dt>
            <dd className="text-right text-lg font-semibold" data-testid="order-total">
              {total}
            </dd>
          </dl>
        )}
      </section>

      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <section className="flex flex-col gap-4" aria-labelledby="who">
          <div className="flex items-center justify-between">
            <h2 id="who" className="text-xl font-semibold">
              Your details
            </h2>
            {account.data && !customer && (
              <Button type="button" variant="ghost" onClick={() => setSigningIn(true)}>
                Sign in
              </Button>
            )}
          </div>
          <Field label="Name" htmlFor="name">
            <Input
              id="name"
              required
              maxLength={80}
              autoComplete="given-name"
              className="text-base"
              value={shownName}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {customer ? (
            <p>
              Signed in as <span className="font-medium">{customer.phone}</span>. We’ll text you
              about this order.
            </p>
          ) : (
            <>
              <Field
                label={needsPhone ? 'Mobile number' : 'Mobile number (optional)'}
                htmlFor="phone"
                hint="Only for messages about your order"
              >
                <Input
                  id="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  required={needsPhone}
                  className="text-base"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </Field>
              {(needsPhone || phone.trim()) && (
                <label className="flex min-h-11 items-center gap-3">
                  <Checkbox
                    required
                    className="size-5 shrink-0"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  Text me updates about this order
                </label>
              )}
            </>
          )}
          <Field label="Note for the café (optional)" htmlFor="notes">
            <Input
              id="notes"
              maxLength={200}
              className="text-base"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </section>

        {table && menu.outlet.onlinePayments && (
          <fieldset className="flex flex-col gap-2">
            <legend className="pb-2 text-xl font-semibold">Payment</legend>
            {(
              [
                ['COUNTER', 'Pay at the counter'],
                ['ONLINE', 'Pay now with UPI or card'],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={cn(
                  'flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border px-4',
                  payment === value ? 'border-primary bg-primary/5' : 'border-border',
                )}
              >
                <input
                  type="radio"
                  name="payment"
                  className="size-5 accent-[var(--primary)]"
                  checked={payment === value}
                  onChange={() => setPayment(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}

        {(error ?? quote.error) && <Alert>{error ?? quote.error}</Alert>}
        {closed && <Alert tone="neutral">{closed}</Alert>}
        <Button
          type="submit"
          size="lg"
          disabled={busy || !!closed || cart.blocked || !quote.data}
          aria-busy={busy}
        >
          {busy
            ? 'Placing your order…'
            : payment === 'ONLINE'
              ? `Pay ${total}`
              : `Place order · ${total}`}
        </Button>
      </form>

      {signingIn && (
        <SignIn
          onClose={() => setSigningIn(false)}
          onSignedIn={(signedIn) => {
            account.setData({ customer: signedIn });
            setSigningIn(false);
          }}
        />
      )}
    </main>
  );
}

/** The server's bill for the cart; asked again when the cart or the menu changes. */
function useQuote(
  where: { outlet: string; channel: 'ONLINE' | 'TABLE' },
  linesJson: string,
  blocked: boolean,
  menuVersion: string,
) {
  const { outlet, channel } = where;
  const key = blocked ? '' : linesJson;
  const [state, setState] = useState<{ key: string; data?: PublicQuoteDto; error?: string }>({
    key: '',
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(() => {
      api<PublicQuoteDto>('/quote', {
        body: { outlet, channel, lines: JSON.parse(key) as unknown },
      }).then(
        (data) => live && setState({ key, data }),
        (error: Error) => live && setState({ key, error: error.message }),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [outlet, channel, key, menuVersion, attempt]);
  const current = key && state.key === key ? state : undefined;
  return {
    data: current?.data,
    error: current?.error,
    reload: () => setAttempt((n) => n + 1),
  };
}
