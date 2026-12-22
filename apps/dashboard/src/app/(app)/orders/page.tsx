'use client';

import {
  OPEN_ORDER_STATUSES,
  ORDER_STATUSES,
  ORDER_STATUS_LABELS,
  formatINR,
  type OrderTicketDto,
} from '@brewops/shared';
import { Alert, Badge, Card, Input, Select, cn } from '@brewops/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { NewOnlineOrders } from '@/components/online-orders';
import { OrderStatusBadge, PaymentBadge } from '@/components/order-badges';
import { errorMessage } from '@/lib/api';
import { useLiveOrders } from '@/lib/live-orders';
import { LiveDot } from '@/lib/realtime';
import { formatBillTime } from '@/lib/receipt';

/** Live order board (TASKS P3-13): today's orders, updating as they change. */
export default function OrdersPage() {
  return (
    <Gate permission="orders.view">
      <OrdersBoard />
    </Gate>
  );
}

function OrdersBoard() {
  const [scope, setScope] = useState<'today' | 'open' | 'all'>('today');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [conflicts, setConflicts] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const params = new URLSearchParams({ scope, limit: '200' });
  if (status) params.set('status', status);
  if (q) params.set('q', q);
  if (conflicts) params.set('conflicts', 'true');
  const filtered = !!(status || q || conflicts);
  const live = useLiveOrders(`/orders?${params.toString()}`, {
    // A filtered or searched list reloads on each change instead of merging
    reload: filtered,
    keep: (t: OrderTicketDto) => scope !== 'open' || OPEN_ORDER_STATUSES.includes(t.status),
  });
  const total = live.orders
    .filter((o) => o.status !== 'CANCELLED' && o.status !== 'PENDING_PAYMENT')
    .reduce((s, o) => s + o.totalPaise, 0);

  return (
    <>
      <PageHeader
        title="Orders"
        description={`${live.orders.length} orders · ${formatINR(total)}`}
        actions={
          <>
            <NewOnlineOrders />
            <LiveDot status={live.status} />
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <Select
          aria-label="Which orders"
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
          className="w-36"
        >
          <option value="today">Today</option>
          <option value="open">Open</option>
          <option value="all">All</option>
        </Select>
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="w-40"
        >
          <option value="">Any status</option>
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ORDER_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        <Input
          type="search"
          aria-label="Search orders"
          placeholder="Order no., code, name or bill no."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-72"
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={conflicts}
            onChange={(e) => setConflicts(e.target.checked)}
          />
          Needs checking
        </label>
      </div>
      {live.error ? (
        <Alert>{errorMessage(live.error)}</Alert>
      ) : live.isLoading ? (
        <Spinner />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Order</th>
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Where</th>
                <th className="px-4 py-3 font-medium">Items</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Payment</th>
                <th className="px-4 py-3 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {live.orders.map((o) => (
                <tr
                  key={o.id}
                  className={cn(
                    'hover:bg-muted/50',
                    o.status === 'CANCELLED' && 'text-muted-foreground',
                  )}
                >
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Link
                      href={`/orders/${o.id}`}
                      className="font-semibold underline-offset-2 hover:underline"
                    >
                      #{o.number}
                    </Link>
                    {o.offline && <Badge className="ml-2">Offline</Badge>}
                    {o.channel !== 'POS' && (
                      <Badge tone="primary" className="ml-2">
                        {o.channel === 'TABLE' ? 'Table QR' : 'Website'}
                      </Badge>
                    )}
                    {o.syncConflict && (
                      <Badge tone="danger" className="ml-2" title={o.syncConflict}>
                        Check
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatBillTime(o.createdAt)}</td>
                  <td className="px-4 py-3">
                    {o.tableName ?? (o.type === 'TAKEAWAY' ? 'Takeaway' : 'Dine-in')}
                    {o.customerName && (
                      <span className="text-muted-foreground"> · {o.customerName}</span>
                    )}
                  </td>
                  <td className="max-w-xs truncate px-4 py-3">
                    {o.lines.map((l) => `${l.quantity}× ${l.name}`).join(', ')}
                  </td>
                  <td className="px-4 py-3">
                    <OrderStatusBadge status={o.status} />
                  </td>
                  <td className="px-4 py-3">
                    <PaymentBadge status={o.paymentStatus} />
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatINR(o.totalPaise)}</td>
                </tr>
              ))}
              {live.orders.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                    No orders.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
