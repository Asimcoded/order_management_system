'use client';

import { formatINR, type OrderDto, type OrderTicketDto } from '@brewops/shared';
import { Alert, Badge, Button, Field, Input } from '@brewops/ui';
import { useChime } from '@brewops/ui/chime';
import { useEffect, useState } from 'react';
import { errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ageLabel, useLiveOrders } from '@/lib/live-orders';
import { loadPrinterSettings, printKot } from '@/lib/printer';
import { Dialog } from './dialog';

/** An order from the website or a table that nobody has accepted yet */
export const isNewOnline = (t: OrderTicketDto) => t.channel !== 'POS' && t.status === 'PLACED';
const REMIND_MS = 8_000;
const QUICK_REASONS = ['Item sold out', 'Too busy right now', 'Closing soon'];

/** Button with the number of new website and table orders; chimes until they are answered. */
export function NewOnlineOrders() {
  const { can } = useAuth();
  return can('orders.accept_online') && can('orders.view') ? <Waiting /> : null;
}

function Waiting() {
  const live = useLiveOrders('/orders?scope=open&status=PLACED&limit=200', { keep: isNewOnline });
  const orders = live.orders
    .filter(isNewOnline)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [open, setOpen] = useState(false);
  const { play, unlock, on, toggle } = useChime();
  const count = orders.length;

  // Browsers allow sound after the first tap
  useEffect(() => {
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, [unlock]);
  useEffect(() => {
    if (!count) return;
    play();
    const timer = setInterval(play, REMIND_MS);
    return () => clearInterval(timer);
  }, [count, play]);

  if (!count && !open) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} data-testid="new-online-orders">
        {count} new online {count === 1 ? 'order' : 'orders'}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="New online orders"
        className="w-[min(40rem,calc(100vw-2rem))]"
        footer={
          <Button variant="ghost" size="sm" aria-pressed={on} onClick={toggle}>
            {on ? 'Sound on' : 'Sound off'}
          </Button>
        }
      >
        {count === 0 && <p className="py-6 text-center">All answered.</p>}
        <ul className="divide-y divide-border">
          {orders.map((order) => (
            <Order key={order.id} order={order} onChanged={live.refetch} />
          ))}
        </ul>
      </Dialog>
    </>
  );
}

function Order({ order, onChanged }: { order: OrderTicketDto; onChanged: () => void }) {
  const [now] = useState(() => Date.now());
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(path: string, body: object, after?: (order: OrderDto) => void) {
    setBusy(true);
    setError(null);
    try {
      const answered = await post<OrderDto>(`/orders/${order.id}/${path}`, body);
      after?.(answered);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
    onChanged();
  }

  return (
    <li
      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
      data-testid={`new-${order.number}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-lg font-semibold">
          #{order.number} {order.tableName ?? 'Pickup'}
          {order.customerName && `, ${order.customerName}`}
        </p>
        <Badge tone={order.paymentStatus === 'PAID' ? 'success' : 'warning'}>
          {order.paymentStatus === 'PAID' ? 'Paid online' : 'Pays at the counter'}
        </Badge>
        <span className="text-sm text-muted-foreground">{ageLabel(order.createdAt, now)}</span>
      </div>
      <ul className="text-sm">
        {order.lines.map((l, i) => (
          <li key={i}>
            {l.quantity} × {l.name}
            {l.modifiers.length > 0 && `, ${l.modifiers.join(', ')}`}
            {l.notes && <em> “{l.notes}”</em>}
          </li>
        ))}
      </ul>
      {order.notes && <p className="rounded-lg bg-muted p-2 text-sm">{order.notes}</p>}
      {error && <Alert>{error}</Alert>}
      {rejecting ? (
        <RejectForm
          paid={order.paymentStatus === 'PAID'}
          busy={busy}
          onBack={() => setRejecting(false)}
          onReject={(reason) => void answer('reject', { reason })}
        />
      ) : (
        <div className="flex items-center gap-2">
          <p className="mr-auto font-semibold tabular-nums">{formatINR(order.totalPaise)}</p>
          <Button variant="outline" disabled={busy} onClick={() => setRejecting(true)}>
            Reject
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void answer('transition', { to: 'ACCEPTED' }, (accepted) => {
                if (loadPrinterSettings().printKot) void printKot(accepted);
              })
            }
          >
            Accept
          </Button>
        </div>
      )}
    </li>
  );
}

export function RejectForm({
  paid,
  busy,
  onBack,
  onReject,
}: {
  paid: boolean;
  busy: boolean;
  onBack: () => void;
  onReject: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onReject(reason.trim());
      }}
    >
      <div className="flex flex-wrap gap-2">
        {QUICK_REASONS.map((r) => (
          <Button key={r} size="sm" variant="secondary" onClick={() => setReason(r)}>
            {r}
          </Button>
        ))}
      </div>
      <Field label="Reason for rejecting" htmlFor="reject-reason">
        <Input
          id="reject-reason"
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" variant="danger" disabled={busy || reason.trim().length < 3}>
          {paid ? 'Reject and refund' : 'Reject order'}
        </Button>
      </div>
    </form>
  );
}
