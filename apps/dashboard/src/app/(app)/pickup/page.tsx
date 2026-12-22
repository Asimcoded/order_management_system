'use client';

import {
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  formatINR,
  type OrderDto,
  type PickupCheckDto,
} from '@brewops/shared';
import { Alert, Button, Card, CardContent, Input } from '@brewops/ui';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@/components/dialog';
import { Gate, PageHeader } from '@/components/no-access';
import { QrScanner } from '@/components/qr-scanner';
import { errorMessage, post } from '@/lib/api';

/** Handover at the counter (TASKS P4-05): scan or type the code, check the items, hand over. */
export default function PickupPage() {
  return (
    <Gate permission="tracker.verify_pickup">
      <Pickup />
    </Gate>
  );
}

function Pickup() {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [check, setCheck] = useState<PickupCheckDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState(false);

  // A USB scanner types like a keyboard: whatever has focus, its text goes into the code field
  // (TC-HW-05). Focusing on keydown is early enough for the first character to land there.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.activeElement instanceof HTMLInputElement) return;
      if (document.querySelector('dialog[open]')) return;
      input.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function verify(ref: string) {
    if (!ref.trim() || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setCheck(null);
    setValue('');
    try {
      setCheck(await post<PickupCheckDto>('/tracker/verify', { ref }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  async function handover(override: boolean) {
    if (!check) return;
    setBusy(true);
    setError(null);
    try {
      const order = await post<OrderDto>(`/tracker/${check.order.id}/handover`, { override });
      setDone(`${order.pickupCode} (order #${order.number}) handed over`);
      setCheck(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="Pickup" description="Scan the customer’s QR or type their code." />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void verify(value);
        }}
      >
        <Input
          ref={input}
          aria-label="Pickup code"
          placeholder="A7K3"
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={500}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-14 font-mono text-2xl tracking-widest"
        />
        <Button type="submit" size="lg" className="h-14" disabled={busy || !value.trim()}>
          Check
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="h-14"
          onClick={() => setCamera(true)}
        >
          Camera
        </Button>
      </form>

      <div className="mt-4 flex flex-col gap-4" aria-live="polite">
        {error && <Alert>{error}</Alert>}
        {done && (
          <p
            className="rounded-xl bg-success/15 p-4 text-lg font-semibold"
            data-testid="handed-over"
          >
            {done}
          </p>
        )}
        {check && <Result check={check} busy={busy} onHandover={(o) => void handover(o)} />}
      </div>

      <Dialog open={camera} onClose={() => setCamera(false)} title="Scan the customer’s QR">
        <QrScanner
          onScan={(text) => {
            setCamera(false);
            void verify(text);
          }}
        />
      </Dialog>
    </div>
  );
}

function Result({
  check,
  busy,
  onHandover,
}: {
  check: PickupCheckDto;
  busy: boolean;
  onHandover: (override: boolean) => void;
}) {
  const { order, ready, canOverride, balancePaise } = check;
  return (
    <Card data-testid="pickup-result">
      <CardContent className="flex flex-col gap-4 pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-mono text-4xl font-bold tracking-widest">{order.pickupCode}</p>
          <p className="text-muted-foreground">
            #{order.number} · {order.tableName ?? ORDER_TYPE_LABELS[order.type]}
            {order.customerName && ` · ${order.customerName}`}
          </p>
        </div>
        <ul className="flex flex-col gap-2 text-lg" aria-label="Items">
          {order.lines.map((l, i) => (
            <li key={i}>
              {l.quantity} × {l.name}
              {l.modifiers.length > 0 && (
                <span className="block pl-6 text-base text-muted-foreground">
                  + {l.modifiers.join(', ')}
                </span>
              )}
              {l.notes && <span className="block pl-6 text-base italic">“{l.notes}”</span>}
            </li>
          ))}
        </ul>
        {order.notes && <p className="rounded-lg bg-muted p-2">{order.notes}</p>}
        {balancePaise > 0 && <Alert>{formatINR(balancePaise)} is still to be paid.</Alert>}
        {ready ? (
          <Button
            size="lg"
            className="h-14 text-lg"
            disabled={busy}
            onClick={() => onHandover(false)}
          >
            Hand over
          </Button>
        ) : (
          <>
            <Alert>
              Not ready yet: {ORDER_STATUS_LABELS[order.status].toLowerCase()}.
              {!canOverride && ' Ask a manager if it must go out now.'}
            </Alert>
            {canOverride && (
              <Button variant="outline" size="lg" disabled={busy} onClick={() => onHandover(true)}>
                Hand over anyway
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
