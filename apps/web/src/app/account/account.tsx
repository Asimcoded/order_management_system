'use client';

import {
  ORDER_STATUS_LABELS,
  formatINR,
  formatIst,
  type CustomerDto,
  type CustomerOrderDto,
} from '@brewops/shared';
import { Alert, Button, Checkbox, Field, Input } from '@brewops/ui';
import { Dialog } from '@brewops/ui/dialog';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { SignIn } from '../../components/sign-in';
import { api, useApi } from '../../lib/api';
import { cartKey, writeCart } from '../../lib/cart';

/** Past orders, order again, and the customer's own data (TASKS P5-12, TC-SEC-10). */
export function Account() {
  const { data, error, reload, setData } = useApi<{ customer: CustomerDto | null }>('/customer');
  const [signingIn, setSigningIn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 px-4 py-6">
      <header>
        <Link href="/order" className="inline-flex min-h-11 items-center underline">
          To the menu
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Your account</h1>
      </header>
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && (
        <>
          <Alert>{error.message}</Alert>
          <Button onClick={reload}>Try again</Button>
        </>
      )}
      {data && !data.customer && (
        <>
          <p>Sign in with your mobile number to see your orders. No password needed.</p>
          <Button size="lg" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        </>
      )}
      {data?.customer && (
        <>
          <Orders />
          <Details
            customer={data.customer}
            onChanged={(customer) => setData({ customer })}
            onGone={(message) => {
              setNotice(message);
              setData({ customer: null });
            }}
          />
        </>
      )}
      {signingIn && (
        <SignIn
          onClose={() => setSigningIn(false)}
          onSignedIn={(customer) => {
            setNotice(null);
            setData({ customer });
            setSigningIn(false);
          }}
        />
      )}
    </main>
  );
}

function Orders() {
  const router = useRouter();
  const { data, error } = useApi<CustomerOrderDto[]>('/customer/orders');
  const again = (order: CustomerOrderDto) => {
    writeCart(
      cartKey(order.outletSlug),
      order.lines.map((l) => ({
        menuItemId: l.menuItemId,
        variantId: l.variantId,
        modifierIds: l.modifierIds,
        quantity: l.quantity,
        notes: '',
        name: l.name,
      })),
    );
    router.push(`/${order.outletSlug}?step=checkout`);
  };
  return (
    <section aria-labelledby="orders">
      <h2 id="orders" className="text-xl font-semibold">
        Orders
      </h2>
      {error && <Alert>{error.message}</Alert>}
      {data?.length === 0 && <p className="py-3 text-muted-foreground">No orders yet.</p>}
      <ul className="divide-y divide-border">
        {data?.map((order) => (
          <li key={order.id} className="flex flex-col gap-2 py-4">
            <div className="flex justify-between gap-3">
              <p className="font-medium">
                {formatIst(new Date(order.createdAt))}, {order.outletName}
              </p>
              <p className="tabular-nums">{formatINR(order.totalPaise)}</p>
            </div>
            <p className="text-sm text-muted-foreground">
              {order.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')}
            </p>
            <p className="text-sm">
              {ORDER_STATUS_LABELS[order.status]}
              {order.refundedPaise > 0 && `, ${formatINR(order.refundedPaise)} refunded`}
              {order.invoiceNumber && `, invoice ${order.invoiceNumber}`}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => again(order)}>
                Order again
              </Button>
              {order.token && (
                <Link
                  href={`/track/${order.token}`}
                  className="flex min-h-11 items-center px-3 text-sm underline"
                >
                  Track
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Details({
  customer,
  onChanged,
  onGone,
}: {
  customer: CustomerDto;
  onChanged: (customer: CustomerDto) => void;
  onGone: (message: string) => void;
}) {
  const [name, setName] = useState(customer.name ?? '');
  const [marketing, setMarketing] = useState(customer.marketing);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setMessage(null);
    try {
      await work();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <section aria-labelledby="details" className="flex flex-col gap-4">
      <h2 id="details" className="text-xl font-semibold">
        Your details
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            onChanged(
              await api<CustomerDto>('/customer', { method: 'PATCH', body: { name, marketing } }),
            );
            setMessage({ ok: true, text: 'Saved' });
          });
        }}
      >
        <p>Mobile number: {customer.phone}</p>
        <Field label="Name" htmlFor="account-name">
          <Input
            id="account-name"
            maxLength={80}
            autoComplete="given-name"
            className="text-base"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <label className="flex min-h-11 items-center gap-3">
          <Checkbox
            className="size-5 shrink-0"
            checked={marketing}
            onChange={(e) => setMarketing(e.target.checked)}
          />
          Send me offers
        </label>
        <Button type="submit" className="self-start">
          Save
        </Button>
      </form>
      {message && <Alert tone={message.ok ? 'success' : 'danger'}>{message.text}</Alert>}
      <div className="flex flex-wrap gap-2 border-t border-border pt-4">
        <Button
          variant="outline"
          onClick={() =>
            void run(async () => {
              await api('/customer/sign-out', { method: 'POST' });
              onGone('You’re signed out.');
            })
          }
        >
          Sign out
        </Button>
        <a
          href="/api/v1/public/customer/export"
          download="my-data.json"
          className="inline-flex h-11 items-center rounded-xl border border-border px-5 text-sm font-medium"
        >
          Download my data
        </a>
        <Button variant="ghost" className="text-danger" onClick={() => setDeleting(true)}>
          Delete account
        </Button>
      </div>
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete your account?"
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              onClick={() =>
                void run(async () => {
                  setDeleting(false);
                  await api('/customer', { method: 'DELETE' });
                  onGone('Your account and personal details are deleted.');
                })
              }
            >
              Delete account
            </Button>
          </>
        }
      >
        <p>
          Your name, number and notes are removed from this café, also from past orders. The café
          keeps the bills without your details, because tax law requires it. This can’t be undone.
        </p>
      </Dialog>
    </section>
  );
}
