'use client';

import { nextKitchenStatus, type OrderStatus, type OrderTicketDto } from '@brewops/shared';
import { Alert, Button, cn } from '@brewops/ui';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gate, Spinner } from '@/components/no-access';
import { errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { backHref } from '@/lib/nav';
import { ageLabel, useLiveOrders } from '@/lib/live-orders';
import { LiveDot } from '@/lib/realtime';

const COLUMNS: { title: string; statuses: OrderStatus[] }[] = [
  { title: 'New', statuses: ['PLACED', 'ACCEPTED'] },
  { title: 'Preparing', statuses: ['PREPARING'] },
  { title: 'Ready', statuses: ['READY'] },
];
const KITCHEN_STATUSES = new Set<OrderStatus>(COLUMNS.flatMap((c) => c.statuses));
const BUMP_LABELS: Partial<Record<OrderStatus, string>> = {
  PLACED: 'Accept',
  ACCEPTED: 'Start',
  PREPARING: 'Ready',
  READY: 'Picked up',
};
/** Minutes after which a ticket turns amber, then red */
const WARN_AFTER = 8;
const LATE_AFTER = 15;
const keep = (t: OrderTicketDto) => KITCHEN_STATUSES.has(t.status);

/** Kitchen display (TASKS P3-12): live tickets, timers, bump and recall, sound on new orders. */
export default function KitchenPage() {
  return (
    <Gate permission="kitchen.view">
      <KitchenDisplay />
    </Gate>
  );
}

function KitchenDisplay() {
  const { can, me } = useAuth();
  const back = backHref(me);
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const chime = useCallback(() => {
    const ctx = audio.current;
    if (!ctx) return;
    [0, 0.18].forEach((delay, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i ? 1046 : 784;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.4);
    });
  }, []);

  const live = useLiveOrders('/orders/kitchen', { keep, onCreated: chime });
  const tickets = live.orders.filter(keep).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const canBump = can('kitchen.update_status');

  async function move(ticket: OrderTicketDto, to: OrderStatus) {
    setBusy(ticket.id);
    setError(null);
    try {
      await post(`/orders/${ticket.id}/transition`, { to });
    } catch (err) {
      setError(`#${ticket.number}: ${errorMessage(err)}`);
      live.refetch();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex h-dvh flex-col bg-muted/40">
      <header className="flex items-center gap-3 border-b border-border bg-card px-3 py-2">
        {back && (
          <Link
            href={back}
            className="rounded-lg px-2 py-1 text-sm hover:bg-muted"
            aria-label="Back to the dashboard"
          >
            ←
          </Link>
        )}
        <h1 className="mr-auto text-lg font-semibold">Kitchen</h1>
        <LiveDot status={live.status} />
        <Button
          variant={sound ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={sound}
          onClick={() => {
            if (!sound) {
              audio.current ??= new AudioContext();
              void audio.current.resume();
              chime();
            } else {
              void audio.current?.suspend();
            }
            setSound(!sound);
          }}
        >
          {sound ? 'Sound on' : 'Turn sound on'}
        </Button>
      </header>
      {error && (
        <div className="px-3 pt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {live.isLoading ? (
        <Spinner />
      ) : live.error ? (
        <div className="p-4">
          <Alert>{errorMessage(live.error)}</Alert>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-3 overflow-x-auto p-3 md:grid-cols-3">
          {COLUMNS.map((column) => {
            const list = tickets.filter((t) => column.statuses.includes(t.status));
            return (
              <section
                key={column.title}
                className="flex min-h-0 flex-col"
                aria-label={column.title}
              >
                <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                  {column.title} · {list.length}
                </h2>
                <ol className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-6">
                  {list.map((t) => (
                    <Ticket
                      key={t.id}
                      ticket={t}
                      now={now}
                      busy={busy === t.id}
                      canBump={canBump}
                      onMove={(to) => void move(t, to)}
                    />
                  ))}
                  {list.length === 0 && (
                    <li className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                      No orders
                    </li>
                  )}
                </ol>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Ticket({
  ticket,
  now,
  busy,
  canBump,
  onMove,
}: {
  ticket: OrderTicketDto;
  now: number;
  busy: boolean;
  canBump: boolean;
  onMove: (to: OrderStatus) => void;
}) {
  const minutes = (now - new Date(ticket.createdAt).getTime()) / 60_000;
  const next = nextKitchenStatus(ticket.status);
  const tone =
    ticket.status === 'READY'
      ? 'ready'
      : minutes >= LATE_AFTER
        ? 'late'
        : minutes >= WARN_AFTER
          ? 'warn'
          : 'ok';
  return (
    <li
      className={cn(
        'rounded-xl border-2 bg-card shadow-sm',
        tone === 'late' && 'border-danger',
        tone === 'warn' && 'border-amber-400',
        tone === 'ready' && 'border-success',
        tone === 'ok' && 'border-border',
      )}
      data-testid={`ticket-${ticket.number}`}
    >
      <div className="flex items-baseline justify-between gap-2 border-b border-border px-3 py-2">
        <p className="text-xl font-bold">#{ticket.number}</p>
        <p className="text-sm">
          {ticket.tableName ?? (ticket.type === 'TAKEAWAY' ? 'Takeaway' : 'Dine-in')}
          {ticket.customerName && ` · ${ticket.customerName}`}
        </p>
        <p
          className={cn(
            'text-sm tabular-nums',
            tone === 'late' ? 'font-semibold text-danger' : 'text-muted-foreground',
          )}
        >
          {ageLabel(ticket.createdAt, now)}
        </p>
      </div>
      <ul className="flex flex-col gap-1 px-3 py-2">
        {ticket.lines.map((l, i) => (
          <li key={i}>
            <p className="font-medium">
              {l.quantity} × {l.name}
            </p>
            {l.modifiers.map((m) => (
              <p key={m} className="pl-5 text-sm text-muted-foreground">
                + {m}
              </p>
            ))}
            {l.notes && (
              <p className="ml-5 border-l-2 border-amber-400 pl-2 text-sm font-medium">{l.notes}</p>
            )}
          </li>
        ))}
      </ul>
      {ticket.notes && (
        <p className="mx-3 mb-2 rounded-lg bg-amber-100 px-2 py-1 text-sm font-medium text-amber-950">
          {ticket.notes}
        </p>
      )}
      {canBump && (
        <div className="flex gap-2 border-t border-border p-2">
          {ticket.status === 'READY' && (
            <Button
              variant="outline"
              className="flex-1"
              disabled={busy}
              onClick={() => onMove('PREPARING')}
            >
              Recall
            </Button>
          )}
          {next && (
            <Button className="flex-[2]" size="lg" disabled={busy} onClick={() => onMove(next)}>
              {BUMP_LABELS[ticket.status]}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
