'use client';

import {
  formatINR,
  formatQuantity,
  roundQuantity,
  toBaseQuantity,
  unitsFor,
  type StockCountDto,
  type Unit,
} from '@brewops/shared';
import { Alert, Button, Card, Field, Input } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { PageHeader, Spinner } from '@/components/no-access';
import { QuantityInput, parseQuantity } from '@/components/stock-bits';
import { api, errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatBillTime } from '@/lib/receipt';
import { useAction, useStockLevels } from '@/lib/stock';

/** Count the shelf; differences become adjustments (TASKS P6-08). */
export default function StockCountPage() {
  const { outletId } = useAuth();
  const levels = useStockLevels();
  const counts = useQuery({
    queryKey: ['stock', 'counts', outletId],
    queryFn: () => api<StockCountDto[]>('/stock/counts'),
    enabled: !!outletId,
  });
  const [amounts, setAmounts] = useState<Record<string, { quantity: string; unit: Unit }>>({});
  const [notes, setNotes] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, run } = useAction();

  if (levels.isLoading) return <Spinner />;
  if (levels.error) return <Alert>{errorMessage(levels.error)}</Alert>;
  const rows = levels.data ?? [];
  const filled = rows.filter((l) => amounts[l.ingredientId]?.quantity.trim());

  async function save() {
    const lines: { ingredientId: string; quantity: number; unit: Unit }[] = [];
    for (const l of filled) {
      const { quantity: text, unit } = amounts[l.ingredientId]!;
      const quantity = parseQuantity(text);
      if (quantity === null) return setError(`Enter a number for ${l.name}`);
      lines.push({ ingredientId: l.ingredientId, quantity, unit });
    }
    setSaved(false);
    if (await run(() => post('/stock/counts', { lines, notes }))) {
      setAmounts({});
      setNotes('');
      setSaved(true);
    }
  }

  return (
    <>
      <PageHeader
        title="Stock count"
        description="Best done when the café is closed: sales while you count would show up as differences. Leave out what you don’t count."
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {saved && (
        <Alert tone="success" className="mb-4">
          Count saved. The stock now says what you counted.
        </Alert>
      )}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Ingredient</th>
              <th className="px-4 py-3 text-right font-medium">On record</th>
              <th className="px-4 py-3 font-medium">Counted</th>
              <th className="px-4 py-3 text-right font-medium">Difference</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((l) => {
              const amount = amounts[l.ingredientId] ?? {
                quantity: '',
                unit: unitsFor(l.unit)[0]!,
              };
              const counted = parseQuantity(amount.quantity);
              const difference =
                counted === null || l.status === 'NOT_COUNTED'
                  ? null
                  : roundQuantity(toBaseQuantity(counted, amount.unit) - l.quantity);
              return (
                <tr key={l.ingredientId}>
                  <td className="px-4 py-2 font-medium">{l.name}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                    {l.status === 'NOT_COUNTED'
                      ? 'never counted'
                      : formatQuantity(l.quantity, l.unit)}
                  </td>
                  <td className="px-4 py-2">
                    <QuantityInput
                      label={`Counted ${l.name}`}
                      base={l.unit}
                      {...amount}
                      onChange={(value) => setAmounts({ ...amounts, [l.ingredientId]: value })}
                    />
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                    {difference === null ? (
                      ''
                    ) : (
                      <span className={difference < 0 ? 'text-danger' : undefined}>
                        {difference > 0 && '+'}
                        {formatQuantity(difference, l.unit)}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-4 text-sm text-muted-foreground">Add ingredients first.</p>
        )}
      </Card>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <Field label="Note" htmlFor="count-note" className="min-w-60 flex-1">
          <Input
            id="count-note"
            maxLength={300}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        <Button onClick={() => void save()} disabled={busy || !filled.length}>
          Save count{filled.length ? ` (${filled.length})` : ''}
        </Button>
      </div>

      {!!counts.data?.length && (
        <>
          <h2 className="mt-8 mb-3 text-lg font-semibold">Earlier counts</h2>
          <Card className="divide-y divide-border">
            {counts.data.map((c) => {
              const off = c.lines.filter((l) => l.counted !== l.expected);
              const value = off.reduce((sum, l) => sum + l.differencePaise, 0);
              return (
                <details key={c.id} className="px-4 py-3 text-sm">
                  <summary className="cursor-pointer">
                    <span className="font-medium">{formatBillTime(c.createdAt)}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {c.userName} · {c.lines.length} counted, {off.length} different
                      {value !== 0 && ` (${formatINR(value)})`}
                      {c.notes && ` · ${c.notes}`}
                    </span>
                  </summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {(off.length ? off : c.lines).map((l) => (
                      <li key={l.ingredientId} className="flex justify-between gap-4">
                        <span>{l.name}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {formatQuantity(l.expected, l.unit)} → {formatQuantity(l.counted, l.unit)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </Card>
        </>
      )}
    </>
  );
}
