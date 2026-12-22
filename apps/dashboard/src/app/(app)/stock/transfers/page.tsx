'use client';

import {
  TRANSFER_STATUS_LABELS,
  formatQuantity,
  type StockTransferDto,
  type Unit,
} from '@brewops/shared';
import { Alert, Badge, Button, Card, Field, Input, Select } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { PageHeader, Spinner } from '@/components/no-access';
import {
  LinesEditor,
  QuantityInput,
  editable,
  emptyLine,
  parseQuantity,
  readLines,
  type Line,
} from '@/components/stock-bits';
import { api, errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatBillTime } from '@/lib/receipt';
import { useAction, useStockLevels } from '@/lib/stock';

/** Stock on its way from one outlet to another (TASKS P6-09). */
export default function TransfersPage() {
  const { me, outletId } = useAuth();
  const transfers = useQuery({
    queryKey: ['stock', 'transfers', outletId],
    queryFn: () => api<StockTransferDto[]>('/stock/transfers'),
    enabled: !!outletId,
  });
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState<StockTransferDto | null>(null);
  const { busy, error, run } = useAction();
  const others = me?.outlets.filter((o) => o.id !== outletId) ?? [];

  if (transfers.isLoading) return <Spinner />;
  return (
    <>
      <PageHeader
        title="Transfers"
        description="Send ingredients to another outlet. They count there once received."
        actions={
          others.length > 0 && <Button onClick={() => setSending(true)}>New transfer</Button>
        }
      />
      {transfers.error && <Alert className="mb-4">{errorMessage(transfers.error)}</Alert>}
      {error && <Alert className="mb-4">{error}</Alert>}
      <Card className="divide-y divide-border">
        {transfers.data?.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <div className="min-w-60 flex-1">
              <p className="font-medium">
                {t.from.name} → {t.to.name}{' '}
                <Badge
                  tone={
                    t.status === 'IN_TRANSIT'
                      ? 'warning'
                      : t.status === 'RECEIVED'
                        ? 'success'
                        : 'neutral'
                  }
                >
                  {TRANSFER_STATUS_LABELS[t.status]}
                </Badge>
              </p>
              <p>
                {t.lines
                  .map((l) => {
                    const sent = `${l.name} ${formatQuantity(l.quantity, l.unit)}`;
                    return l.received !== null && l.received !== l.quantity
                      ? `${sent} (${formatQuantity(l.received, l.unit)} arrived)`
                      : sent;
                  })
                  .join(', ')}
              </p>
              <p className="text-xs text-muted-foreground">
                {[formatBillTime(t.createdAt), t.sentBy, t.notes].filter(Boolean).join(' · ')}
              </p>
            </div>
            {t.status === 'IN_TRANSIT' && t.to.id === outletId && (
              <Button size="sm" onClick={() => setReceiving(t)}>
                Receive
              </Button>
            )}
            {t.status === 'IN_TRANSIT' && t.from.id === outletId && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  confirm('Cancel this transfer? The stock comes back here.') &&
                  void run(() => post(`/stock/transfers/${t.id}/cancel`))
                }
              >
                Cancel
              </Button>
            )}
          </div>
        ))}
        {!transfers.data?.length && (
          <p className="p-4 text-sm text-muted-foreground">
            {others.length
              ? 'No transfers yet.'
              : 'Transfers need a second outlet. You have access to one.'}
          </p>
        )}
      </Card>
      {sending && <SendDialog outlets={others} onClose={() => setSending(false)} />}
      {receiving && <ReceiveDialog transfer={receiving} onClose={() => setReceiving(null)} />}
    </>
  );
}

function SendDialog({
  outlets,
  onClose,
}: {
  outlets: { id: string; name: string }[];
  onClose: () => void;
}) {
  const levels = useStockLevels();
  const [to, setTo] = useState(outlets[0]!.id);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const { busy, error, setError, run } = useAction();

  async function save() {
    const read = readLines(lines);
    if (typeof read === 'string') return setError(read);
    if (await run(() => post('/stock/transfers', { toOutletId: to, notes, lines: read })))
      onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="New transfer"
      className="w-[min(44rem,calc(100vw-2rem))]"
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Send
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="To" htmlFor="transfer-to">
          <Select id="transfer-to" value={to} onChange={(e) => setTo(e.target.value)}>
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <LinesEditor
          lines={lines}
          onChange={setLines}
          ingredients={(levels.data ?? []).map((l) => ({
            id: l.ingredientId,
            name: `${l.name} (${formatQuantity(l.quantity, l.unit)} here)`,
            unit: l.unit,
          }))}
          blank={emptyLine}
        />
        <Field label="Note" htmlFor="transfer-note">
          <Input
            id="transfer-note"
            maxLength={300}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function ReceiveDialog({ transfer, onClose }: { transfer: StockTransferDto; onClose: () => void }) {
  const [amounts, setAmounts] = useState(
    transfer.lines.map((l) => ({ ...l, ...editable(l.quantity, l.unit), base: l.unit })),
  );
  const { busy, error, setError, run } = useAction();

  async function save() {
    const lines: { ingredientId: string; quantity: number; unit: Unit }[] = [];
    for (const a of amounts) {
      const quantity = parseQuantity(a.quantity);
      if (quantity === null) return setError(`Enter how much ${a.name} arrived`);
      lines.push({ ingredientId: a.ingredientId, quantity, unit: a.unit });
    }
    if (await run(() => post(`/stock/transfers/${transfer.id}/receive`, { lines }))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Receive from ${transfer.from.name}`}
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Add to stock
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {error && <Alert>{error}</Alert>}
        <p className="text-muted-foreground">Change an amount if less arrived than was sent.</p>
        {amounts.map((a, i) => (
          <div key={a.ingredientId} className="flex items-center justify-between gap-3">
            <span>{a.name}</span>
            <QuantityInput
              label={`Arrived ${a.name}`}
              base={a.base}
              quantity={a.quantity}
              unit={a.unit}
              onChange={(v) => setAmounts(amounts.map((x, j) => (j === i ? { ...x, ...v } : x)))}
            />
          </div>
        ))}
      </div>
    </Dialog>
  );
}
