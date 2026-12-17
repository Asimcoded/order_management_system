'use client';

import { formatINR, type ShiftDto, type ShiftReportDto } from '@brewops/shared';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  cn,
} from '@brewops/ui';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { parseRupees } from '@/components/menu-bits';
import { errorMessage, post } from '@/lib/api';
import { printHtml } from '@/lib/printer';
import { esc, formatBillTime, methodLabel } from '@/lib/receipt';

/** A register starts its day by counting the float (TASKS P3-10) */
export function OpenShiftCard({
  deviceName,
  canOpen,
  onOpened,
}: {
  deviceName: string;
  canOpen: boolean;
  onOpened: (shift: ShiftDto) => void;
}) {
  const [cash, setCash] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function open() {
    const paise = parseRupees(cash);
    if (paise === undefined) {
      setError('Enter the cash in the drawer in rupees');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onOpened(await post<ShiftDto>('/pos/shift/open', { openingCashPaise: paise ?? 0 }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mx-auto mt-10 w-full max-w-md">
      <CardHeader>
        <CardTitle>Open a shift on {deviceName}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canOpen ? (
          <>
            <p className="text-sm text-muted-foreground">
              Count the cash in the drawer before the first bill.
            </p>
            <Field label="Opening cash ₹" htmlFor="opening-cash">
              <Input
                id="opening-cash"
                inputMode="decimal"
                value={cash}
                onChange={(e) => setCash(e.target.value)}
                autoFocus
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button size="lg" disabled={busy} onClick={open}>
              {busy ? 'Opening…' : 'Open shift'}
            </Button>
          </>
        ) : (
          <Alert tone="neutral">Ask a manager to open a shift on this register.</Alert>
        )}
      </CardContent>
    </Card>
  );
}

export function CashMovementDialog({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (shift: ShiftDto) => void;
}) {
  const [type, setType] = useState<'IN' | 'OUT'>('OUT');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const paise = parseRupees(amount);
    if (!paise) {
      setError('Enter an amount in rupees');
      return;
    }
    try {
      onDone(await post<ShiftDto>('/pos/shift/cash', { type, amountPaise: paise, reason }));
      setAmount('');
      setReason('');
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Cash in / out"
      footer={<Button onClick={save}>Save</Button>}
    >
      <div className="flex flex-col gap-4">
        <div className="flex gap-2" role="radiogroup" aria-label="Direction">
          {(['IN', 'OUT'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={type === t}
              onClick={() => setType(t)}
              className={cn(
                'min-h-11 flex-1 rounded-xl border text-sm',
                type === t ? 'border-primary bg-primary/10 font-medium' : 'border-border',
              )}
            >
              {t === 'IN' ? 'Cash in (float)' : 'Cash out (paid out)'}
            </button>
          ))}
        </div>
        <Field label="Amount ₹" htmlFor="move-amount">
          <Input
            id="move-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Reason" htmlFor="move-reason">
          <Input
            id="move-reason"
            maxLength={120}
            value={reason}
            placeholder="e.g. Milk from the market"
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

/** Closing: count the cash, see expected vs counted, print the shift report (TC-SHIFT-02) */
export function CloseShiftDialog({
  open,
  onClose,
  onClosed,
}: {
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ShiftReportDto | null>(null);
  const [busy, setBusy] = useState(false);

  async function close() {
    const paise = parseRupees(counted);
    if (paise === undefined || paise === null) {
      setError('Enter the cash you counted in rupees');
      return;
    }
    setBusy(true);
    try {
      setReport(
        await post<ShiftReportDto>('/pos/shift/close', {
          countedCashPaise: paise,
          note: note || null,
        }),
      );
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={report ? onClosed : onClose}
      title={report ? 'Shift closed' : 'Close shift'}
      footer={
        report ? (
          <>
            <Button variant="outline" onClick={() => void printHtml(shiftReportHtml(report))}>
              Print report
            </Button>
            <Button onClick={onClosed}>Done</Button>
          </>
        ) : (
          <Button variant="danger" disabled={busy} onClick={close}>
            {busy ? 'Closing…' : 'Close shift'}
          </Button>
        )
      }
    >
      {report ? (
        <ShiftReport report={report} />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Count the cash in the drawer. The expected amount is shown after you close.
          </p>
          <Field label="Cash counted ₹" htmlFor="counted-cash">
            <Input
              id="counted-cash"
              inputMode="decimal"
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
              autoFocus
            />
          </Field>
          <Field label="Note (optional)" htmlFor="close-note">
            <Input
              id="close-note"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </Dialog>
  );
}

export function ShiftReport({ report }: { report: ShiftReportDto }) {
  const c = report.cash;
  const diff = c.differencePaise;
  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="shift-report">
      <dl className="grid grid-cols-2 gap-y-1">
        <dt>Opening cash</dt>
        <dd className="text-right">{formatINR(c.openingPaise)}</dd>
        <dt>Cash sales</dt>
        <dd className="text-right">{formatINR(c.salesPaise)}</dd>
        <dt>Cash refunds</dt>
        <dd className="text-right">−{formatINR(c.refundsPaise)}</dd>
        <dt>Cash in</dt>
        <dd className="text-right">{formatINR(c.inPaise)}</dd>
        <dt>Cash out</dt>
        <dd className="text-right">−{formatINR(c.outPaise)}</dd>
        <dt className="font-medium">Expected in drawer</dt>
        <dd className="text-right font-medium">{formatINR(c.expectedPaise)}</dd>
        {c.countedPaise !== null && (
          <>
            <dt className="font-medium">Counted</dt>
            <dd className="text-right font-medium">{formatINR(c.countedPaise)}</dd>
          </>
        )}
        {diff !== null && (
          <>
            <dt className="font-semibold">
              {diff === 0 ? 'Matches' : diff > 0 ? 'Over' : 'Short'}
            </dt>
            <dd
              className={cn(
                'text-right font-semibold',
                diff < 0 ? 'text-danger' : diff > 0 ? 'text-accent-foreground' : 'text-success',
              )}
            >
              {formatINR(Math.abs(diff))}
            </dd>
          </>
        )}
      </dl>
      <table className="w-full">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="font-normal">Method</th>
            <th className="text-right font-normal">Payments</th>
            <th className="text-right font-normal">Refunds</th>
            <th className="text-right font-normal">Net</th>
          </tr>
        </thead>
        <tbody>
          {report.byMethod.map((m) => (
            <tr key={m.method}>
              <td>{methodLabel(m.method)}</td>
              <td className="text-right">{formatINR(m.paymentsPaise)}</td>
              <td className="text-right">{formatINR(m.refundsPaise)}</td>
              <td className="text-right">{formatINR(m.netPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-muted-foreground">
        {report.orderCount} orders · {report.cancelledCount} cancelled · discounts{' '}
        {formatINR(report.discountPaise)} · sales {formatINR(report.totalPaise)}
      </p>
    </div>
  );
}

function shiftReportHtml(r: ShiftReportDto): string {
  const c = r.cash;
  const row = (a: string, b: string) =>
    `<tr><td>${a}</td><td style="text-align:right">${b}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}body{margin:0;padding:4mm;width:80mm;font:12px/1.4 ui-monospace,monospace}table{width:100%}h1{font-size:14px;text-align:center}</style></head><body>
  <h1>Shift report · ${esc(r.shift.deviceName)}</h1>
  <p>Opened ${formatBillTime(r.shift.openedAt)} by ${esc(r.shift.openedByName ?? '')}<br>Closed ${r.shift.closedAt ? formatBillTime(r.shift.closedAt) : '—'} by ${esc(r.shift.closedByName ?? '')}</p>
  <table>${row('Opening cash', formatINR(c.openingPaise))}${row('Cash sales', formatINR(c.salesPaise))}${row('Cash refunds', '-' + formatINR(c.refundsPaise))}${row('Cash in', formatINR(c.inPaise))}${row('Cash out', '-' + formatINR(c.outPaise))}${row('<b>Expected</b>', '<b>' + formatINR(c.expectedPaise) + '</b>')}${row('<b>Counted</b>', c.countedPaise === null ? '—' : '<b>' + formatINR(c.countedPaise) + '</b>')}${row('<b>Difference</b>', c.differencePaise === null ? '—' : '<b>' + formatINR(c.differencePaise) + '</b>')}</table><hr>
  <table>${r.byMethod.map((m) => row(methodLabel(m.method), formatINR(m.netPaise))).join('')}</table><hr>
  <p>${r.orderCount} orders, ${r.cancelledCount} cancelled<br>Discounts ${formatINR(r.discountPaise)}<br>Sales ${formatINR(r.totalPaise)}</p>
  ${r.shift.movements.map((m) => `<div>${m.type === 'IN' ? 'In' : 'Out'} ${formatINR(m.amountPaise)} · ${esc(m.reason)}</div>`).join('')}
  </body></html>`;
}
