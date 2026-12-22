'use client';

import { formatINR, formatQuantity, type StockReportDto } from '@brewops/shared';
import { Alert, Card, Field, Input, cn } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** YYYY-MM-DD in IST, `days` ago */
const day = (days: number) =>
  new Date(Date.now() - days * 24 * 3600_000).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Kolkata',
  });

/** What recipes say was used against what counts found (TASKS P6-08). */
export default function StockReportPage() {
  const { outletId } = useAuth();
  const [from, setFrom] = useState(() => day(6));
  const [to, setTo] = useState(() => day(0));
  const report = useQuery({
    queryKey: ['stock', 'report', outletId, from, to],
    queryFn: () => api<StockReportDto>(`/stock/report?from=${from}&to=${to}`),
    enabled: !!outletId && !!from && !!to,
  });
  const data = report.data;

  return (
    <>
      <PageHeader
        title="Usage report"
        description="“Missing or extra” is what counts found against what recipes say was used. A steady gap means waste, theft or a wrong recipe."
      />
      <div className="mb-4 flex flex-wrap gap-3">
        <Field label="From" htmlFor="report-from">
          <Input
            id="report-from"
            type="date"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
          />
        </Field>
        <Field label="To" htmlFor="report-to">
          <Input
            id="report-to"
            type="date"
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
          />
        </Field>
      </div>
      {report.error && <Alert className="mb-4">{errorMessage(report.error)}</Alert>}
      {report.isLoading && <Spinner />}
      {data && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            {(
              [
                ['Used by orders', data.usedPaise],
                ['Wasted', data.wastedPaise],
                ['Missing or extra', data.differencePaise],
              ] as const
            ).map(([label, paise]) => (
              <Card key={label} className="p-4">
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className={cn('text-xl font-semibold', paise < 0 && 'text-danger')}>
                  {formatINR(paise)}
                </p>
              </Card>
            ))}
          </div>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Ingredient</th>
                  {['Start', 'Bought', 'Used', 'Wasted', 'Moved', 'Missing / extra', 'End'].map(
                    (h) => (
                      <th key={h} className="px-4 py-3 text-right font-medium">
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.rows.map((r) => {
                  const q = (value: number) => (value ? formatQuantity(value, r.unit) : '—');
                  return (
                    <tr key={r.ingredientId} className="whitespace-nowrap tabular-nums">
                      <td className="px-4 py-2 font-medium">{r.name}</td>
                      <td className="px-4 py-2 text-right">{q(r.opening)}</td>
                      <td className="px-4 py-2 text-right">{q(r.bought)}</td>
                      <td className="px-4 py-2 text-right">{q(r.used)}</td>
                      <td className="px-4 py-2 text-right">{q(r.wasted)}</td>
                      <td className="px-4 py-2 text-right">{q(r.transferred)}</td>
                      <td
                        className={cn(
                          'px-4 py-2 text-right',
                          r.difference < 0 && 'font-medium text-danger',
                        )}
                      >
                        {q(r.difference)}
                        {r.differencePaise !== 0 && (
                          <span className="block text-xs">{formatINR(r.differencePaise)}</span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">{q(r.closing)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!data.rows.length && (
              <p className="p-4 text-sm text-muted-foreground">No stock moved in these days.</p>
            )}
          </Card>
        </>
      )}
    </>
  );
}
