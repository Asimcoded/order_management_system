'use client';

import { formatINR, type ShiftDto, type ShiftReportDto } from '@brewops/shared';
import { Alert, Badge, Card, cn } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { ShiftReport } from '@/components/pos/shift';
import { api, errorMessage } from '@/lib/api';
import { formatBillTime } from '@/lib/receipt';

/** Register shifts and their cash counts (TASKS P3-10). */
export default function ShiftsPage() {
  return (
    <Gate permission="reports.staff">
      <Shifts />
    </Gate>
  );
}

function Shifts() {
  const shifts = useQuery({
    queryKey: ['shifts'],
    queryFn: () => api<ShiftDto[]>('/pos/shifts?limit=60'),
  });
  const [open, setOpen] = useState<string | null>(null);
  const report = useQuery({
    queryKey: ['shift-report', open],
    queryFn: () => api<ShiftReportDto>(`/pos/shifts/${open}/report`),
    enabled: !!open,
  });

  return (
    <>
      <PageHeader
        title="Shifts"
        description="Cash drawer shifts on each register: opening float, expected and counted cash."
      />
      {shifts.isLoading ? (
        <Spinner />
      ) : shifts.error ? (
        <Alert>{errorMessage(shifts.error)}</Alert>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Register</th>
                <th className="px-4 py-3 font-medium">Opened</th>
                <th className="px-4 py-3 font-medium">Closed</th>
                <th className="px-4 py-3 text-right font-medium">Expected</th>
                <th className="px-4 py-3 text-right font-medium">Counted</th>
                <th className="px-4 py-3 text-right font-medium">Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shifts.data!.map((s) => (
                <tr
                  key={s.id}
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => setOpen(s.id)}
                >
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      className="font-medium underline-offset-2 hover:underline"
                    >
                      {s.deviceName}
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    {formatBillTime(s.openedAt)}
                    <span className="text-muted-foreground"> · {s.openedByName}</span>
                  </td>
                  <td className="px-4 py-3">
                    {s.closedAt ? (
                      <>
                        {formatBillTime(s.closedAt)}
                        <span className="text-muted-foreground"> · {s.closedByName}</span>
                      </>
                    ) : (
                      <Badge tone="success">Open</Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {s.expectedCashPaise === null ? '—' : formatINR(s.expectedCashPaise)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {s.countedCashPaise === null ? '—' : formatINR(s.countedCashPaise)}
                  </td>
                  <td
                    className={cn(
                      'px-4 py-3 text-right font-medium',
                      (s.differencePaise ?? 0) < 0 && 'text-danger',
                    )}
                  >
                    {s.differencePaise === null ? '—' : formatINR(s.differencePaise)}
                  </td>
                </tr>
              ))}
              {shifts.data!.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    No shifts yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}
      <Dialog open={!!open} onClose={() => setOpen(null)} title="Shift report">
        {report.data ? (
          <ShiftReport report={report.data} />
        ) : report.error ? (
          <Alert>{errorMessage(report.error)}</Alert>
        ) : (
          <Spinner />
        )}
      </Dialog>
    </>
  );
}
