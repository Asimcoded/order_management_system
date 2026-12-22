'use client';

import {
  SOCKET_PATH,
  TRACKER_EVENTS,
  TRACKER_STEPS,
  trackerStep,
  type CheckoutDto,
  type OrderStatus,
  type TrackerDto,
} from '@brewops/shared';
import { Alert, Button, cn } from '@brewops/ui';
import { useChime } from '@brewops/ui/chime';
import { QrCode } from '@brewops/ui/qr';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../../../lib/api';
import { payOnline } from '../../../lib/pay';

const HEADLINES: Record<OrderStatus, [title: string, body: string]> = {
  PENDING_PAYMENT: [
    'Waiting for payment',
    'We start as soon as it’s paid. Unpaid orders are cancelled after 15 minutes.',
  ],
  PLACED: ['We’ve got your order', 'The kitchen will start on it soon.'],
  ACCEPTED: ['We’ve got your order', 'The kitchen will start on it soon.'],
  PREPARING: ['Being prepared', 'Keep this page open. It changes when your order is ready.'],
  READY: ['Ready to collect', 'Show this code at the counter.'],
  COMPLETED: ['Collected', 'Enjoy, and see you again.'],
  CANCELLED: ['Order cancelled', 'Please ask at the counter if you didn’t expect this.'],
  REFUNDED: ['Order refunded', 'Please ask at the counter if you didn’t expect this.'],
};
const isOver = (status: OrderStatus) => trackerStep(status) === null || status === 'COMPLETED';

/** The customer's live order page (TASKS P4-03). Shows no personal data, items or prices. */
export function Tracker({ orderRef }: { orderRef: string }) {
  const [order, setOrder] = useState<TrackerDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [online, setOnline] = useState(true);
  const chime = useChime();

  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/v1/public/track/${encodeURIComponent(orderRef)}`, { signal: abort.signal })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          (TrackerDto & { message?: string }) | null;
        if (!res.ok || !body) {
          throw new Error(
            res.status < 500 && body?.message
              ? body.message
              : 'We couldn’t load your order. Please try again.',
          );
        }
        setOrder(body);
        setError(null);
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        setError(
          err instanceof TypeError
            ? 'You seem to be offline. Check your connection and try again.'
            : (err as Error).message,
        );
      });
    return () => abort.abort();
  }, [orderRef, attempt]);

  const announced = useRef(false);
  const { play } = chime;
  const update = useCallback(
    (change: Pick<TrackerDto, 'status' | 'statusChangedAt'>) => {
      setOrder((current) => (current ? { ...current, ...change } : current));
      if (change.status !== 'READY') announced.current = false;
      else if (!announced.current) {
        announced.current = true;
        play();
        // Phones only (and only after the page was touched); ignored elsewhere
        navigator.vibrate?.([200, 100, 200]);
      }
    },
    [play],
  );

  const token = order?.token;
  const over = order ? isOver(order.status) : false;
  useEffect(() => {
    if (!token || over) return;
    const socket = io({ path: SOCKET_PATH, auth: { guest: true }, reconnectionDelayMax: 10_000 });
    socket.on('connect', async () => {
      const ack = (await socket
        .timeout(10_000)
        .emitWithAck('track', { token })
        .catch(() => null)) as { ok: boolean; order?: TrackerDto } | null;
      setOnline(!!ack);
      if (ack?.order) update(ack.order);
      if (!ack && socket.connected) socket.disconnect().connect();
    });
    socket.on('disconnect', () => setOnline(false));
    socket.on(TRACKER_EVENTS.order, (message: { data: TrackerDto }) => update(message.data));
    return () => {
      socket.disconnect();
    };
  }, [token, over, update]);

  const status = order?.status;
  useEffect(() => {
    if (!status) return;
    const before = document.title;
    document.title = HEADLINES[status][0];
    return () => {
      document.title = before;
    };
  }, [status]);

  if (error && !order) {
    return (
      <Shell>
        <Alert>{error}</Alert>
        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        <Link href="/track" className="text-center text-sm underline">
          Type a different code
        </Link>
      </Shell>
    );
  }
  if (!order) {
    return (
      <Shell>
        <p className="text-center text-muted-foreground" role="status">
          Finding your order…
        </p>
      </Shell>
    );
  }

  const [title, body] = HEADLINES[order.status];
  const step = trackerStep(order.status);
  const ready = order.status === 'READY';
  return (
    <Shell ready={ready}>
      <header>
        <p className={cn('text-sm', ready ? 'text-white/80' : 'text-muted-foreground')}>
          {order.cafeName}
          {order.outletName !== order.cafeName && `, ${order.outletName}`}
        </p>
        <div role="status">
          <h1 className="mt-1 text-4xl font-semibold tracking-tight" data-testid="tracker-status">
            {title}
          </h1>
          <p className="mt-2">{body}</p>
        </div>
      </header>

      {step !== null && order.status !== 'PENDING_PAYMENT' && <Steps step={step} ready={ready} />}

      {!over && order.status !== 'PENDING_PAYMENT' && (
        <section
          aria-label="Your pickup code"
          className="flex flex-col items-center gap-2 rounded-3xl bg-white p-6 text-black shadow-sm"
        >
          <p className="font-mono text-6xl font-bold tracking-widest" data-testid="tracker-code">
            {order.code}
          </p>
          <QrCode
            value={`${window.location.origin}/track/${order.token}`}
            label={`QR code for order ${order.code}`}
            className="w-44"
          />
          <p className="text-sm text-neutral-600">
            {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'} ·{' '}
            {order.type === 'TAKEAWAY' ? 'Takeaway' : 'Dine-in'}
          </p>
        </section>
      )}

      {!over && order.canPay && (
        <PayNow token={order.token} onDone={() => setAttempt((n) => n + 1)} />
      )}

      {!over && !ready && order.status !== 'PENDING_PAYMENT' && (
        <Button variant="outline" size="lg" aria-pressed={chime.on} onClick={chime.toggle}>
          {chime.on ? 'Sound on: we’ll chime when it’s ready' : 'Play a sound when it’s ready'}
        </Button>
      )}
      {!over && !online && (
        <p className="text-center text-sm" role="status">
          Reconnecting…
        </p>
      )}
    </Shell>
  );
}

/** For an online order whose payment window was closed, and a table's bill */
function PayNow({ token, onDone }: { token: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      await payOnline(
        token,
        await api<CheckoutDto>(`/orders/${token}/checkout`, { method: 'POST' }),
      );
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
    onDone();
  };
  return (
    <>
      {error && <Alert className="bg-card">{error}</Alert>}
      <Button size="lg" disabled={busy} onClick={() => void pay()}>
        {busy ? 'Opening payment…' : 'Pay now'}
      </Button>
    </>
  );
}

function Shell({ children, ready = false }: { children: React.ReactNode; ready?: boolean }) {
  return (
    <main
      className={cn(
        'min-h-dvh transition-colors duration-500 motion-reduce:transition-none',
        ready && 'bg-[oklch(0.42_0.1_150)] text-white',
      )}
    >
      <div className="mx-auto flex max-w-md flex-col gap-6 px-6 py-10">{children}</div>
    </main>
  );
}

function Steps({ step, ready }: { step: number; ready: boolean }) {
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="Progress">
      {TRACKER_STEPS.map((label, i) => (
        <li key={label} aria-current={i === step ? 'step' : undefined}>
          <span
            className={cn(
              'block h-1.5 rounded-full',
              i <= step ? (ready ? 'bg-white' : 'bg-primary') : ready ? 'bg-white/30' : 'bg-border',
            )}
          />
          <span className={cn('mt-2 block text-xs', i === step ? 'font-semibold' : 'opacity-70')}>
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}
