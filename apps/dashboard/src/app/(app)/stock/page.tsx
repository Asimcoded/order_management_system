'use client';

import {
  STOCK_REASON_LABELS,
  WASTAGE_REASONS,
  formatQuantity,
  unitsFor,
  type StockLevelDto,
  type StockMovementDto,
  type StockStatus,
  type Unit,
} from '@brewops/shared';
import { Alert, Button, Card, Field, Input, Select, cn } from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { parseRupees } from '@/components/menu-bits';
import { PageHeader, Spinner } from '@/components/no-access';
import { QuantityInput, StockBadge, parseQuantity } from '@/components/stock-bits';
import { api, errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { LiveDot, useLiveRoom } from '@/lib/realtime';
import { formatBillTime } from '@/lib/receipt';
import { useAction, useStockLevels } from '@/lib/stock';

const URGENCY: Record<StockStatus, number> = { OUT: 0, LOW: 1, NOT_COUNTED: 2, OK: 3 };

/** What is on the shelf right now, most urgent first (TASKS P6-10). */
export default function LiveStockPage() {
  const { can, outletId } = useAuth();
  const queryClient = useQueryClient();
  const levels = useStockLevels();
  const reload = () => void queryClient.invalidateQueries({ queryKey: ['stock'] });
  const status = useLiveRoom('stock', outletId, { onMessage: reload, onResync: reload });
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<StockStatus | null>(null);
  const [dialog, setDialog] = useState<{
    kind: 'in' | 'waste' | 'history';
    level: StockLevelDto;
  } | null>(null);

  if (levels.isLoading) return <Spinner />;
  if (levels.error) return <Alert>{errorMessage(levels.error)}</Alert>;
  const all = levels.data ?? [];
  const shown = all
    .filter((l) => l.name.toLowerCase().includes(search.trim().toLowerCase()))
    .filter((l) => !only || l.status === only)
    .sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || a.name.localeCompare(b.name));
  const number = (s: StockStatus) => all.filter((l) => l.status === s).length;

  return (
    <>
      <PageHeader
        title="Live stock"
        description="Goes down with every order by its recipe. Tap a number to filter."
        actions={<LiveDot status={status} />}
      />
      {!all.length ? (
        <Card className="p-6 text-sm text-muted-foreground">
          No ingredients yet.{' '}
          {can('inventory.create') && (
            <Link href="/stock/ingredients" className="font-medium text-foreground underline">
              Add your first ingredients
            </Link>
          )}
        </Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            {(
              [
                ['OUT', 'Out'],
                ['LOW', 'Low'],
                ['NOT_COUNTED', 'Not counted'],
                ['OK', 'OK'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={only === key}
                onClick={() => setOnly(only === key ? null : key)}
                className={cn(
                  'min-w-24 rounded-xl border bg-card px-4 py-2 text-left',
                  only === key ? 'border-primary' : 'border-border',
                )}
              >
                <span className="block text-xl font-semibold">{number(key)}</span>
                <span className="text-xs text-muted-foreground">{label}</span>
              </button>
            ))}
            <Input
              aria-label="Search ingredients"
              placeholder="Search"
              className="w-48 sm:ml-auto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-border text-left text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Ingredient</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">On hand</th>
                  <th className="px-4 py-3 text-right font-medium">Alert at</th>
                  <th className="px-4 py-3 text-right font-medium">Used today</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.map((l) => (
                  <tr key={l.ingredientId}>
                    <td className="px-4 py-2 font-medium">
                      {can('inventory.view') ? (
                        <button
                          type="button"
                          className="underline-offset-2 hover:underline"
                          onClick={() => setDialog({ kind: 'history', level: l })}
                        >
                          {l.name}
                        </button>
                      ) : (
                        l.name
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <StockBadge status={l.status} />
                    </td>
                    <td
                      className={cn(
                        'px-4 py-2 text-right font-medium whitespace-nowrap tabular-nums',
                        l.status === 'OUT' && 'text-danger',
                      )}
                    >
                      {l.status === 'NOT_COUNTED' ? '—' : formatQuantity(l.quantity, l.unit)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                      {l.reorderLevel ? formatQuantity(l.reorderLevel, l.unit) : '—'}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                      {l.usedToday ? formatQuantity(l.usedToday, l.unit) : '—'}
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex justify-end gap-2">
                        {can('inventory.purchase_orders') && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Stock in ${l.name}`}
                            onClick={() => setDialog({ kind: 'in', level: l })}
                          >
                            Stock in
                          </Button>
                        )}
                        {can('inventory.adjust_stock') && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Wastage ${l.name}`}
                            onClick={() => setDialog({ kind: 'waste', level: l })}
                          >
                            Wastage
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <p className="p-4 text-sm text-muted-foreground">Nothing matches.</p>}
          </Card>
        </>
      )}
      {dialog?.kind === 'in' && (
        <StockInDialog level={dialog.level} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'waste' && (
        <WastageDialog level={dialog.level} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'history' && (
        <HistoryDialog level={dialog.level} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

const useAmount = (level: StockLevelDto) =>
  useState<{ quantity: string; unit: Unit }>({ quantity: '', unit: unitsFor(level.unit)[0]! });

/** Bought without a purchase order */
function StockInDialog({ level, onClose }: { level: StockLevelDto; onClose: () => void }) {
  const [amount, setAmount] = useAmount(level);
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, setError, run } = useAction();

  async function save() {
    const quantity = parseQuantity(amount.quantity);
    if (!quantity) return setError('Enter how much came in');
    const totalPaise = parseRupees(cost);
    if (totalPaise == null) return setError('Enter what it cost (0 if it was free)');
    const body = {
      ingredientId: level.ingredientId,
      quantity,
      unit: amount.unit,
      totalPaise,
      note,
    };
    if (await run(() => post('/stock/purchases', body))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Stock in: ${level.name}`}
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Add to stock
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Amount" htmlFor="in-amount">
          <QuantityInput label="Amount" base={level.unit} {...amount} onChange={setAmount} />
        </Field>
        <Field
          label="Total cost (₹)"
          htmlFor="in-cost"
          hint="What you paid, with GST. Used for the average cost."
        >
          <Input
            id="in-cost"
            inputMode="decimal"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
          />
        </Field>
        <Field label="Note" htmlFor="in-note">
          <Input
            id="in-note"
            maxLength={120}
            placeholder="Shop or bill number"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function WastageDialog({ level, onClose }: { level: StockLevelDto; onClose: () => void }) {
  const [amount, setAmount] = useAmount(level);
  const [reason, setReason] = useState<string>(WASTAGE_REASONS[0]);
  const { busy, error, setError, run } = useAction();

  async function save() {
    const quantity = parseQuantity(amount.quantity);
    if (!quantity) return setError('Enter how much was wasted');
    const body = { ingredientId: level.ingredientId, quantity, unit: amount.unit, reason };
    if (await run(() => post('/stock/wastage', body))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Wastage: ${level.name}`}
      footer={
        <Button variant="danger" onClick={() => void save()} disabled={busy}>
          Take off stock
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Amount" htmlFor="waste-amount">
          <QuantityInput label="Amount" base={level.unit} {...amount} onChange={setAmount} />
        </Field>
        <Field label="Reason" htmlFor="waste-reason">
          <Select id="waste-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            {WASTAGE_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

function HistoryDialog({ level, onClose }: { level: StockLevelDto; onClose: () => void }) {
  const history = useQuery({
    queryKey: ['stock', 'movements', level.ingredientId],
    queryFn: () =>
      api<StockMovementDto[]>(`/stock/movements?ingredientId=${level.ingredientId}&limit=50`),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${level.name}: last 50 changes`}
      className="w-[min(44rem,calc(100vw-2rem))]"
    >
      {history.isLoading && <Spinner />}
      {history.error && <Alert>{errorMessage(history.error)}</Alert>}
      <ul className="divide-y divide-border text-sm">
        {history.data?.map((m) => (
          <li key={m.id} className="flex items-baseline gap-3 py-2">
            <div className="min-w-0 flex-1">
              {m.refType === 'order' ? (
                <Link href={`/orders/${m.refId}`} className="underline underline-offset-2">
                  {STOCK_REASON_LABELS[m.reason]}
                </Link>
              ) : (
                STOCK_REASON_LABELS[m.reason]
              )}
              <p className="truncate text-xs text-muted-foreground">
                {[formatBillTime(m.createdAt), m.userName, m.note].filter(Boolean).join(' · ')}
              </p>
            </div>
            <span className={cn('tabular-nums', m.change < 0 ? 'text-foreground' : 'text-success')}>
              {m.change > 0 && '+'}
              {formatQuantity(m.change, m.unit)}
            </span>
            <span className="w-24 text-right text-muted-foreground tabular-nums">
              {formatQuantity(m.balanceAfter, m.unit)}
            </span>
          </li>
        ))}
      </ul>
      {history.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>
      )}
    </Dialog>
  );
}
