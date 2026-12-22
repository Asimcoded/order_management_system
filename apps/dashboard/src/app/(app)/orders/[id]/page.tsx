'use client';

import {
  ORDER_STATUS_LABELS,
  canTransition,
  formatINR,
  nextKitchenStatus,
  type BuyerInput,
  type InvoiceDto,
  type OrderDto,
  type OrderStatus,
  type TenderInput,
} from '@brewops/shared';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Select,
} from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { parseRupees } from '@/components/menu-bits';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { OrderStatusBadge, PaymentBadge } from '@/components/order-badges';
import { RejectForm } from '@/components/online-orders';
import { OnlineRequestDialog, type OnlineAsk } from '@/components/pos/online-request';
import { PaymentDialog } from '@/components/pos/payment';
import { api, errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useOnlinePayments } from '@/lib/pos';
import { printReceipt } from '@/lib/printer';
import { formatBillTime, methodLabel, pickupOf, receiptFromInvoice } from '@/lib/receipt';

/** One order: what was ordered, money, history; settle, cancel, refund, reprint (TASKS P3-13). */
export default function OrderPage() {
  return (
    <Gate permission="orders.view">
      <OrderDetail />
    </Gate>
  );
}

const STEP_LABELS: Partial<Record<OrderStatus, string>> = {
  ACCEPTED: 'Accept',
  PREPARING: 'Start preparing',
  READY: 'Mark ready',
  COMPLETED: 'Mark picked up',
};

function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<OrderDto>(`/orders/${id}`),
  });
  const [dialog, setDialog] = useState<'settle' | 'cancel' | 'reject' | 'refund' | null>(null);
  const [asking, setAsking] = useState<OnlineAsk | null>(null);
  const gateway = useOnlinePayments();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (order.isLoading) return <Spinner />;
  if (!order.data) return <Alert>{errorMessage(order.error)}</Alert>;
  const o = order.data;

  async function run(action: () => Promise<unknown>, after?: () => void) {
    setBusy(true);
    setError(null);
    try {
      await action();
      after?.();
      await order.refetch();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function reprint() {
    if (!o.invoice) return;
    await run(async () => {
      const invoice = await post<InvoiceDto>(`/invoices/${o.invoice!.id}/print`);
      await printReceipt(
        receiptFromInvoice(invoice, {
          orderType: o.type,
          tableName: o.tableName,
          pickup: pickupOf(o),
        }),
      );
    });
  }

  const next = nextKitchenStatus(o.status);
  const open = !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(o.status);
  const cancellable = canTransition(o.status, 'CANCELLED');
  const refundable = o.status === 'COMPLETED' && o.paidPaise - o.refundedPaise > 0;

  return (
    <>
      <PageHeader
        title={`Order #${o.number}`}
        description={`${formatBillTime(o.createdAt)} · ${o.tableName ?? (o.type === 'TAKEAWAY' ? 'Takeaway' : 'Dine-in')}${o.customerName ? ` · ${o.customerName}` : ''}${o.placedByName ? ` · by ${o.placedByName}` : ''}`}
        actions={
          <>
            <Link href="/orders" className="self-center text-sm underline">
              All orders
            </Link>
            {o.invoice && (
              <Button variant="outline" disabled={busy} onClick={() => void reprint()}>
                Reprint bill
              </Button>
            )}
            {o.balancePaise > 0 && open && can('orders.create') && (
              <Button disabled={busy} onClick={() => setDialog('settle')}>
                Settle {formatINR(o.balancePaise)}
              </Button>
            )}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <OrderStatusBadge status={o.status} />
        <PaymentBadge status={o.paymentStatus} />
        {o.pickupCode && (
          <span className="text-sm">
            Pickup code <span className="font-mono font-semibold">{o.pickupCode}</span>
          </span>
        )}
        {o.invoice && (
          <span className="text-sm text-muted-foreground">
            Bill {o.invoice.number}
            {o.invoice.status === 'CANCELLED' && ' (cancelled)'}
          </span>
        )}
      </div>
      {o.syncConflict && (
        <Alert className="mb-4">
          <p>
            {o.offline && 'Made offline; check this bill: '}
            {o.syncConflict}
          </p>
          {can('orders.refund') && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={busy}
              onClick={() => void run(() => post(`/orders/${o.id}/checked`))}
            >
              Mark as checked
            </Button>
          )}
        </Alert>
      )}
      {o.cancelReason && (
        <Alert tone="neutral" className="mb-4">
          Cancelled: {o.cancelReason}
        </Alert>
      )}
      {error && <Alert className="mb-4">{error}</Alert>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Items</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                {o.orderLines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2">
                      <p className="font-medium">
                        {l.quantity} × {l.name}
                      </p>
                      {l.modifiers.length > 0 && (
                        <p className="text-muted-foreground">
                          + {l.modifiers.map((m) => m.name).join(', ')}
                        </p>
                      )}
                      {l.notes && <p className="italic">“{l.notes}”</p>}
                    </td>
                    <td className="py-2 text-right text-muted-foreground">
                      {formatINR(l.unitPricePaise)}
                      {o.docType === 'TAX_INVOICE' && ` · GST ${l.taxRateBp / 100}%`}
                    </td>
                    <td className="py-2 text-right tabular-nums">{formatINR(l.grossPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {o.notes && <p className="mt-3 rounded-lg bg-muted p-2 text-sm">{o.notes}</p>}
            <dl className="mt-4 grid grid-cols-2 gap-y-1 border-t border-border pt-3 text-sm">
              <dt>Subtotal</dt>
              <dd className="text-right">{formatINR(o.totals.subtotalPaise)}</dd>
              {o.totals.discountPaise > 0 && (
                <>
                  <dt>
                    Discount {o.totals.discountLabel && `(${o.totals.discountLabel})`}
                    {o.discountApprovedByName && (
                      <span className="text-muted-foreground">
                        {' '}
                        · approved by {o.discountApprovedByName}
                      </span>
                    )}
                  </dt>
                  <dd className="text-right">−{formatINR(o.totals.discountPaise)}</dd>
                </>
              )}
              {o.totals.serviceChargePaise > 0 && (
                <>
                  <dt>Service charge</dt>
                  <dd className="text-right">{formatINR(o.totals.serviceChargePaise)}</dd>
                </>
              )}
              {o.totals.cgstPaise > 0 && (
                <>
                  <dt>CGST + SGST</dt>
                  <dd className="text-right">
                    {formatINR(o.totals.cgstPaise + o.totals.sgstPaise)}
                  </dd>
                </>
              )}
              {o.totals.roundOffPaise !== 0 && (
                <>
                  <dt>Round off</dt>
                  <dd className="text-right">{formatINR(o.totals.roundOffPaise)}</dd>
                </>
              )}
              <dt className="font-semibold">Total</dt>
              <dd className="text-right font-semibold">{formatINR(o.totals.totalPaise)}</dd>
            </dl>
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Status</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              <div className="flex flex-wrap gap-2">
                {next &&
                  (can('orders.update_status') ||
                    can('kitchen.update_status') ||
                    (o.status === 'PLACED' && can('orders.accept_online'))) && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void run(() => post(`/orders/${o.id}/transition`, { to: next }))
                      }
                    >
                      {STEP_LABELS[next] ?? ORDER_STATUS_LABELS[next]}
                    </Button>
                  )}
                {o.channel !== 'POS' && o.status === 'PLACED' && can('orders.accept_online') && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setDialog('reject')}
                  >
                    Reject
                  </Button>
                )}
                {cancellable && can('orders.cancel') && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setDialog('cancel')}
                  >
                    Cancel order
                  </Button>
                )}
                {refundable && can('orders.refund') && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setDialog('refund')}
                  >
                    Refund
                  </Button>
                )}
              </div>
              <ol className="flex flex-col gap-2" aria-label="History">
                {o.history.map((h, i) => (
                  <li key={i} className="flex justify-between gap-2">
                    <span>
                      {ORDER_STATUS_LABELS[h.to]}
                      {h.reason && <span className="text-muted-foreground"> · {h.reason}</span>}
                    </span>
                    <span className="text-right text-muted-foreground">
                      {new Date(h.at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {h.userName && ` · ${h.userName}`}
                    </span>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Payments</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              {o.payments.length === 0 && <p className="text-muted-foreground">Not paid yet.</p>}
              {o.payments.map((p) => (
                <div key={p.id} className="flex justify-between gap-2">
                  <span>
                    {p.kind === 'REFUND' ? 'Refund' : 'Paid'} · {methodLabel(p.method)}
                    {p.reference && <span className="text-muted-foreground"> · {p.reference}</span>}
                  </span>
                  <span className="tabular-nums">
                    {p.kind === 'REFUND' && '−'}
                    {formatINR(p.amountPaise)}
                  </span>
                </div>
              ))}
              {o.gatewayRefunds.map((r, i) => (
                <p
                  key={i}
                  className={r.status === 'FAILED' ? 'text-danger' : 'text-muted-foreground'}
                >
                  {formatINR(r.amountPaise)} back to the customer’s bank:{' '}
                  {
                    { PENDING: 'on its way', PROCESSED: 'sent by Razorpay', FAILED: 'failed' }[
                      r.status
                    ]
                  }
                </p>
              ))}
              {o.refundedPaise > 0 && (
                <p className="text-muted-foreground">
                  Refunded {formatINR(o.refundedPaise)} in all.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <PaymentDialog
        open={dialog === 'settle'}
        totalPaise={o.balancePaise}
        canPayLater={false}
        canCash={can('payments.collect_cash')}
        canOnline={can('payments.collect_online')}
        gateway={gateway}
        customerPhone={o.customerPhone}
        onAsk={(ask) => {
          setDialog(null);
          setAsking(ask);
        }}
        taxInvoice={o.docType === 'TAX_INVOICE'}
        offline={false}
        busy={busy}
        error={error}
        onClose={() => setDialog(null)}
        onPay={(payments: TenderInput[] | null, buyer: BuyerInput | null) =>
          void run(
            async () => {
              const settled = await post<OrderDto>(`/orders/${o.id}/settle`, { payments, buyer });
              if (settled.invoice) {
                const invoice = await post<InvoiceDto>(`/invoices/${settled.invoice.id}/print`);
                void printReceipt(
                  receiptFromInvoice(invoice, {
                    orderType: o.type,
                    tableName: o.tableName,
                    pickup: pickupOf(o),
                  }),
                  {
                    cash: payments?.some((p) => p.method === 'CASH'),
                  },
                );
              }
            },
            () => setDialog(null),
          )
        }
      />
      {asking && (
        <OnlineRequestDialog
          order={o}
          ask={asking}
          onPaid={() => {
            setAsking(null);
            void order.refetch();
          }}
          onOtherWay={() => {
            setAsking(null);
            setDialog('settle');
          }}
          onClose={() => setAsking(null)}
        />
      )}
      <Dialog
        open={dialog === 'reject'}
        onClose={() => setDialog(null)}
        title={`Reject order #${o.number}`}
      >
        {error && <Alert className="mb-3">{error}</Alert>}
        <RejectForm
          paid={o.paidPaise > 0}
          busy={busy}
          onBack={() => setDialog(null)}
          onReject={(reason) =>
            void run(
              () => post(`/orders/${o.id}/reject`, { reason }),
              () => setDialog(null),
            )
          }
        />
      </Dialog>
      {dialog === 'cancel' && (
        <ReasonDialog
          title={`Cancel order #${o.number}`}
          action={o.paidPaise > 0 ? `Cancel and refund ${formatINR(o.paidPaise)}` : 'Cancel order'}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onConfirm={(reason) =>
            void run(
              () => post(`/orders/${o.id}/cancel`, { reason }),
              () => setDialog(null),
            )
          }
        />
      )}
      {dialog === 'refund' && (
        <RefundDialog
          leftPaise={o.paidPaise - o.refundedPaise}
          onlinePaise={o.onlineRefundablePaise}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onConfirm={(body) =>
            void run(
              () => post(`/orders/${o.id}/refund`, body),
              () => setDialog(null),
            )
          }
        />
      )}
    </>
  );
}

function ReasonDialog({
  title,
  action,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  title: string;
  action: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <Button
          variant="danger"
          disabled={busy || reason.trim().length < 3}
          onClick={() => onConfirm(reason.trim())}
        >
          {action}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Reason" htmlFor="reason">
          <Input
            id="reason"
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            autoFocus
          />
        </Field>
        <p className="text-sm text-muted-foreground">
          The bill number stays used and is marked cancelled.
        </p>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

function RefundDialog({
  leftPaise,
  onlinePaise,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  leftPaise: number;
  /** Paid online: can go back to the customer’s bank */
  onlinePaise: number;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (body: { amountPaise: number | null; method: string; reason: string }) => void;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(onlinePaise > 0 ? 'ONLINE' : 'CASH');
  const maxPaise = method === 'ONLINE' ? onlinePaise : leftPaise;
  const [reason, setReason] = useState('');
  const paise = parseRupees(amount);
  const invalid = paise === undefined || (paise !== null && (paise <= 0 || paise > maxPaise));
  return (
    <Dialog
      open
      onClose={onClose}
      title="Refund"
      footer={
        <Button
          variant="danger"
          disabled={busy || invalid || reason.trim().length < 3}
          onClick={() =>
            onConfirm({ amountPaise: paise ?? maxPaise, method, reason: reason.trim() })
          }
        >
          Refund {formatINR(paise ?? maxPaise)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Field
          label="Amount ₹"
          htmlFor="refund-amount"
          hint={`Up to ${formatINR(maxPaise)}. Leave empty for all of that.`}
        >
          <Input
            id="refund-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Refund by" htmlFor="refund-method">
          <Select id="refund-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {onlinePaise > 0 && <option value="ONLINE">Back to the customer’s UPI or card</option>}
            <option value="CASH">Cash</option>
            <option value="UPI">UPI</option>
            <option value="CARD">Card</option>
          </Select>
        </Field>
        <Field label="Reason" htmlFor="refund-reason">
          <Input
            id="refund-reason"
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <p className="text-sm text-muted-foreground">A credit note is issued against the bill.</p>
        {invalid && amount && <Alert>Enter an amount up to {formatINR(maxPaise)}.</Alert>}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
