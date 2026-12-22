'use client';

import {
  STOCK_EVENTS,
  BillError,
  formatINR,
  type BuyerInput,
  type InvoiceDto,
  type OrderDto,
  type PosConfigDto,
  type PublicMenuItemDto,
  type TenderInput,
} from '@brewops/shared';
import { Alert, Badge, Button, Select, cn } from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@/components/dialog';
import { DietMark } from '@/components/menu-bits';
import { Spinner } from '@/components/no-access';
import { ApiError, api, errorMessage, isNetworkError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { backHref } from '@/lib/nav';
import {
  addToCart,
  cacheConfig,
  cachedConfig,
  cartBill,
  cartLine,
  emptyCart,
  loadHeld,
  needsApproval,
  nextOfflineNumber,
  orderBody,
  queueBill,
  queuedBills,
  saveHeld,
  syncQueue,
  type Cart,
  type HeldCart,
} from '@/lib/pos';
import { printKot, printReceipt, loadPrinterSettings } from '@/lib/printer';
import { useLiveRoom } from '@/lib/realtime';
import { pickupOf, receiptFromInvoice, type ReceiptData } from '@/lib/receipt';
import {
  ApprovalDialog,
  CustomerDialog,
  DiscountDialog,
  HeldDialog,
  ItemDialog,
  PrinterDialog,
  Stepper,
} from './pos-dialogs';
import { NewOnlineOrders } from '@/components/online-orders';
import { OnlineRequestDialog, type OnlineAsk } from './online-request';
import { PaymentDialog } from './payment';
import { CashMovementDialog, CloseShiftDialog, OpenShiftCard } from './shift';

type DialogName =
  | 'item'
  | 'discount'
  | 'customer'
  | 'approval'
  | 'payment'
  | 'online'
  | 'held'
  | 'printer'
  | 'cash'
  | 'close'
  | 'done'
  | null;

/**
 * The counter (TASKS P3-05): menu grid, cart, payment, receipt. Keeps billing (cash) while the
 * connection is down, with the register's own bill series (TASKS P3-14).
 */
export function PosScreen() {
  const { me, can, logout, outletId } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [online, setOnline] = useState(true);
  const config = useQuery({
    queryKey: ['pos-config'],
    queryFn: async () => {
      try {
        const fresh = await api<PosConfigDto>('/pos/config');
        void cacheConfig(fresh);
        setOnline(true);
        return fresh;
      } catch (error) {
        const cached = isNetworkError(error) ? await cachedConfig() : undefined;
        if (!cached) throw error;
        setOnline(false);
        return cached;
      }
    },
    refetchOnWindowFocus: false,
  });

  // Sold out / back on: the menu on the counter updates at once (TC-MENU-05)
  useLiveRoom('stock', outletId, {
    onMessage: (message) => {
      // Every sale moves stock; only what can be sold matters here
      if (message.event !== STOCK_EVENTS.availability) return;
      void queryClient.invalidateQueries({ queryKey: ['pos-config'] });
    },
    onResync: () => void queryClient.invalidateQueries({ queryKey: ['pos-config'] }),
  });

  const [cart, setCart] = useState<Cart>(emptyCart);
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<DialogName>(null);
  const [item, setItem] = useState<PublicMenuItemDto | null>(null);
  const [held, setHeld] = useState<HeldCart[]>(() =>
    typeof localStorage === 'undefined' ? [] : loadHeld(),
  );
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<{
    receipt: ReceiptData | null;
    pickupCode: string | null;
    order: string;
    changePaise: number;
    offline: boolean;
  } | null>(null);
  const [queue, setQueue] = useState({ pending: 0, failed: 0 });
  /** One key per checkout: a retry after a timeout never makes a second order */
  const checkoutKey = useRef<string | null>(null);
  const pendingPayment = useRef<{
    payments: TenderInput[] | null;
    buyer: BuyerInput | null;
    ask?: OnlineAsk;
  } | null>(null);
  /** An order made for an online payment that isn't in yet */
  const [awaiting, setAwaiting] = useState<{ order: OrderDto; ask: OnlineAsk } | null>(null);

  const refreshQueue = useCallback(async () => {
    const bills = await queuedBills();
    setQueue({
      pending: bills.filter((b) => !b.error).length,
      failed: bills.filter((b) => b.error).length,
    });
  }, []);

  /** Sends offline bills when the connection is back */
  const sync = useCallback(async () => {
    const result = await syncQueue().catch(() => null);
    if (result?.sent.length) {
      setOnline(true);
      setNotice(`${result.sent.length} offline bill${result.sent.length > 1 ? 's' : ''} sent`);
      void queryClient.invalidateQueries({ queryKey: ['pos-config'] });
    }
    await refreshQueue();
  }, [queryClient, refreshQueue]);

  useEffect(() => {
    const first = setTimeout(() => void sync(), 0);
    const goOnline = () => {
      setOnline(true);
      void sync();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    const timer = setInterval(() => void sync(), 30_000);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      clearInterval(timer);
      clearTimeout(first);
    };
  }, [sync]);

  const data = config.data;
  const categories = useMemo(
    () => (data?.menu.categories ?? []).filter((c) => c.items.length > 0),
    [data],
  );
  const shownItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q)
      return categories.flatMap((c) => c.items).filter((i) => i.name.toLowerCase().includes(q));
    return (categories.find((c) => c.id === category) ?? categories[0])?.items ?? [];
  }, [categories, category, search]);

  const bill = useMemo(() => {
    if (!data || cart.lines.length === 0) return null;
    try {
      return cartBill(cart, data);
    } catch (error) {
      if (error instanceof BillError) return error;
      throw error;
    }
  }, [cart, data]);

  if (config.isLoading) return <Spinner label="Loading the register…" />;
  if (!data) {
    return (
      <div className="p-8">
        <Alert>{errorMessage(config.error)}</Alert>
      </div>
    );
  }

  const isRegister = !!data.device;
  const shiftOpen = !!data.shift;
  const money = bill && !(bill instanceof BillError) ? bill : null;
  const itemCount = cart.lines.reduce((s, l) => s + l.quantity, 0);

  function update(patch: Partial<Cart>) {
    setCart((c) => ({ ...c, ...patch }));
    checkoutKey.current = null;
  }

  function pick(menuItem: PublicMenuItemDto) {
    if (menuItem.soldOut) return;
    if (menuItem.variants.length === 0 && menuItem.modifierGroups.length === 0) {
      setCart((c) => addToCart(c, cartLine(menuItem, null, [])));
      checkoutKey.current = null;
      return;
    }
    setItem(menuItem);
    setDialog('item');
  }

  function hold() {
    if (!cart.lines.length) return;
    const table = data!.tables.find((t) => t.id === cart.tableId);
    const label = cart.customerName || table?.name || `Order ${held.length + 1}`;
    const next = [
      ...held,
      { id: crypto.randomUUID(), label, heldAt: new Date().toISOString(), cart },
    ];
    setHeld(next);
    saveHeld(next);
    setCart(emptyCart());
    checkoutKey.current = null;
  }

  async function finish(order: OrderDto, payments: TenderInput[] | null) {
    const settings = loadPrinterSettings();
    const cash = payments?.some((p) => p.method === 'CASH') ?? false;
    let receipt: ReceiptData | null = null;
    if (order.invoice) {
      const invoice = await api<InvoiceDto>(`/orders/${order.id}/invoice`);
      receipt = receiptFromInvoice(invoice, {
        orderType: order.type,
        tableName: order.tableName,
        duplicate: false,
        pickup: pickupOf(order),
      });
      void api(`/invoices/${invoice.id}/print`, { method: 'POST' }).catch(() => undefined);
      void printReceipt(receipt, { cash });
    }
    if (settings.printKot) void printKot(order);
    const changePaise =
      payments?.reduce((s, p) => s + (p.tenderedPaise ? p.tenderedPaise - p.amountPaise : 0), 0) ??
      0;
    setDone({
      receipt,
      order: `#${order.number}`,
      pickupCode: pickupOf(order)?.code ?? null,
      changePaise,
      offline: false,
    });
    setDialog('done');
    setAwaiting(null);
    if (!awaiting) setCart(emptyCart());
    checkoutKey.current = null;
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
  }

  /** Cash bill while offline: own series number, printed now, sent later */
  async function billOffline(payments: TenderInput[]) {
    if (!data || !money) return;
    if (!isRegister || !data.offlineSeries) {
      setPayError('Offline billing only works on a registered register.');
      return;
    }
    if (payments.some((p) => p.method !== 'CASH')) {
      setPayError('The connection is down: only cash can be taken. Try again for UPI or card.');
      return;
    }
    if (needsApproval(money, data)) {
      setPayError('This discount needs a manager’s approval, which needs the connection.');
      return;
    }
    const number = await nextOfflineNumber(data);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const body = {
      ...orderBody(cart),
      payments,
      offline: {
        id,
        invoiceNumber: number,
        createdAt,
        shiftId: data.shift?.id ?? null,
        lines: cart.lines.map((l) => ({
          unitPricePaise: l.unitPricePaise,
          taxRateBp: data.itemTax[l.menuItemId]?.rateBp ?? 0,
        })),
        totalPaise: money.totalPaise,
      },
    };
    const table = data.tables.find((t) => t.id === cart.tableId);
    const receipt: ReceiptData = {
      docType: money.docType,
      seller: data.seller,
      number,
      issuedAt: createdAt,
      orderNumber: null,
      orderType: cart.type,
      tableName: cart.type === 'DINE_IN' ? (table?.name ?? null) : null,
      buyer: null,
      placeOfSupply: `${data.seller.stateCode} - ${data.seller.stateName}`,
      lines: cart.lines.map((l, i) => ({
        description: [l.name, ...l.modifierNames.map((m) => `+ ${m}`)].join(' '),
        quantity: l.quantity,
        unitPricePaise: l.unitPricePaise,
        totalPaise: l.unitPricePaise * l.quantity,
        taxRateBp: money.lines[i]!.taxRateBp,
      })),
      totals: {
        subtotalPaise: money.subtotalPaise,
        discountPaise: money.discountPaise,
        discountLabel: cart.discount
          ? cart.discount.type === 'PERCENT'
            ? `${cart.discount.value / 100}%`
            : `${formatINR(cart.discount.value)} off`
          : null,
        serviceChargePaise: money.serviceChargePaise,
        cgstPaise: money.cgstPaise,
        sgstPaise: money.sgstPaise,
        igstPaise: money.igstPaise,
        roundOffPaise: money.roundOffPaise,
        totalPaise: money.totalPaise,
      },
      taxSummary: money.taxSummary,
      payments: payments.map((p) => ({
        method: p.method,
        amountPaise: p.amountPaise,
        tenderedPaise: p.tenderedPaise ?? null,
        changePaise: p.tenderedPaise ? p.tenderedPaise - p.amountPaise : null,
      })),
      declaration:
        money.docType === 'BILL_OF_SUPPLY'
          ? 'Composition taxable person, not eligible to collect tax on supplies'
          : null,
      duplicate: false,
      cancelled: false,
      offline: true,
    };
    await queueBill({ id, body, receipt, queuedAt: createdAt, error: null });
    void printReceipt(receipt, { cash: true });
    if (loadPrinterSettings().printKot) {
      void printKot({
        number: 0,
        pickupCode: null,
        type: cart.type,
        tableName: receipt.tableName,
        customerName: cart.customerName || null,
        notes: cart.notes || null,
        createdAt,
        lines: cart.lines.map((l) => ({
          name: l.name,
          quantity: l.quantity,
          modifiers: l.modifierNames,
          notes: l.notes || null,
        })),
      });
    }
    const changePaise = payments.reduce(
      (s, p) => s + (p.tenderedPaise ? p.tenderedPaise - p.amountPaise : 0),
      0,
    );
    setDone({ receipt, order: number, pickupCode: null, changePaise, offline: true });
    setDialog('done');
    setCart(emptyCart());
    checkoutKey.current = null;
    await refreshQueue();
  }

  async function charge(
    payments: TenderInput[] | null,
    buyer: BuyerInput | null,
    { approval, ask }: { approval?: { userId: string; pin: string }; ask?: OnlineAsk } = {},
  ) {
    setBusy(true);
    setPayError(null);
    setApprovalError(null);
    pendingPayment.current = { payments, buyer, ask };
    checkoutKey.current ??= crypto.randomUUID();
    try {
      if (awaiting) {
        // The order exists already: only its payment changes
        if (ask) {
          setAwaiting({ ...awaiting, ask });
          setDialog('online');
          return;
        }
        const settled = await api<OrderDto>(`/orders/${awaiting.order.id}/settle`, {
          method: 'POST',
          body: JSON.stringify({ payments, buyer }),
        });
        await finish(settled, payments);
        return;
      }
      if (!online && payments) {
        await billOffline(payments);
        return;
      }
      const order = await api<OrderDto>('/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': checkoutKey.current },
        body: JSON.stringify({
          ...orderBody(cart),
          payments,
          buyer,
          approval: approval ?? null,
          awaitOnline: !!ask,
        }),
      });
      if (ask) {
        setAwaiting({ order, ask });
        setCart(emptyCart());
        checkoutKey.current = null;
        setDialog('online');
        return;
      }
      await finish(order, payments);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.body.details as { code?: string } | undefined)?.code === 'DISCOUNT_APPROVAL_REQUIRED'
      ) {
        setDialog('approval');
        return;
      }
      if (approval && error instanceof ApiError && error.status === 403) {
        setApprovalError(error.message);
        setDialog('approval');
        return;
      }
      if (isNetworkError(error) && payments && !awaiting) {
        setOnline(false);
        await billOffline(payments);
        return;
      }
      setPayError(errorMessage(error));
      setDialog('payment');
    } finally {
      setBusy(false);
    }
  }

  /** The payment window was closed: the order stays open for a while and is found under Orders */
  function leaveAwaiting() {
    if (awaiting) {
      setNotice(
        `Order #${awaiting.order.number} isn’t paid yet. Find it under Orders; it is cancelled if it isn’t paid in time.`,
      );
      setAwaiting(null);
    }
    setDialog(null);
  }

  const back = backHref(me);
  const header = (
    <header className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2">
      {back && (
        <Link
          href={back}
          className="rounded-lg px-2 py-1 text-sm hover:bg-muted"
          aria-label="Back to the dashboard"
        >
          ←
        </Link>
      )}
      <div className="mr-auto">
        <p className="text-sm font-semibold">{data.outlet.name}</p>
        <p className="text-xs text-muted-foreground">
          {data.device ? `${data.device.name} (${data.device.code})` : 'Not a register'} ·{' '}
          {me?.user.name}
        </p>
      </div>
      {!online && <Badge tone="danger">Offline · cash only</Badge>}
      {queue.pending > 0 && (
        <Button variant="outline" size="sm" onClick={() => void sync()}>
          {queue.pending} bill{queue.pending > 1 ? 's' : ''} to send
        </Button>
      )}
      {queue.failed > 0 && <Badge tone="danger">{queue.failed} refused, ask a manager</Badge>}
      {held.length > 0 && (
        <Button variant="outline" size="sm" onClick={() => setDialog('held')}>
          Held ({held.length})
        </Button>
      )}
      {online && <NewOnlineOrders />}
      {can('tracker.verify_pickup') && (
        <Link href="/pickup" className="rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted">
          Pickup
        </Link>
      )}
      {shiftOpen && can('pos.cash_in_out') && (
        <Button variant="ghost" size="sm" onClick={() => setDialog('cash')}>
          Cash in/out
        </Button>
      )}
      {shiftOpen && can('pos.close_shift') && (
        <Button variant="ghost" size="sm" onClick={() => setDialog('close')}>
          Close shift
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => setDialog('printer')}>
        Printer
      </Button>
      {me?.lockedOutletId && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void logout().then(() => router.replace('/pin'))}
        >
          Switch user
        </Button>
      )}
    </header>
  );

  if (isRegister && !shiftOpen) {
    return (
      <div className="flex min-h-dvh flex-col">
        {header}
        <OpenShiftCard
          deviceName={data.device!.name}
          canOpen={can('pos.open_shift')}
          onOpened={() => void queryClient.invalidateQueries({ queryKey: ['pos-config'] })}
        />
      </div>
    );
  }

  const canPay = isRegister && shiftOpen;
  const table = data.tables.find((t) => t.id === cart.tableId);

  return (
    <div className="flex h-dvh flex-col">
      {header}
      {notice && (
        <div className="px-3 pt-2">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      {!isRegister && (
        <div className="px-3 pt-2">
          <Alert tone="neutral">
            This screen isn’t a register, so it can only take pay-later dine-in orders. Sign in with
            a PIN on a registered register to take payments.
          </Alert>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Menu */}
        <section className="flex min-h-0 flex-1 flex-col" aria-label="Menu">
          <div
            className="flex gap-2 overflow-x-auto border-b border-border p-2"
            role="tablist"
            aria-label="Categories"
          >
            <input
              type="search"
              aria-label="Search the menu"
              placeholder="Search…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-11 w-36 shrink-0 rounded-xl border border-border bg-background px-3 text-sm"
            />
            {categories.map((c) => {
              const active = !search && (category ?? categories[0]?.id) === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setCategory(c.id);
                    setSearch('');
                  }}
                  className={cn(
                    'h-11 shrink-0 rounded-xl px-4 text-sm whitespace-nowrap',
                    active ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/70',
                  )}
                >
                  {c.name}
                </button>
              );
            })}
          </div>
          <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-2 sm:grid-cols-3 xl:grid-cols-4">
            {shownItems.map((i) => (
              <button
                key={i.id}
                type="button"
                disabled={i.soldOut}
                onClick={() => pick(i)}
                className="flex min-h-24 flex-col justify-between rounded-xl border border-border bg-card p-3 text-left hover:border-primary disabled:opacity-50"
              >
                <span className="flex items-start gap-2 text-sm font-medium">
                  <DietMark type={i.dietType} className="mt-0.5" />
                  {i.name}
                </span>
                <span className="flex items-center justify-between text-sm text-muted-foreground">
                  {formatINR(i.variants[0]?.pricePaise ?? i.pricePaise)}
                  {i.variants.length > 0 && '+'}
                  {i.soldOut && <Badge tone="danger">Sold out</Badge>}
                </span>
              </button>
            ))}
            {shownItems.length === 0 && (
              <p className="col-span-full p-6 text-center text-sm text-muted-foreground">
                Nothing here.
              </p>
            )}
          </div>
        </section>

        {/* Cart */}
        <aside
          className="flex min-h-0 w-full flex-col border-t border-border bg-card lg:w-[26rem] lg:border-t-0 lg:border-l"
          aria-label="Current order"
        >
          <div className="flex gap-2 border-b border-border p-2">
            {(['TAKEAWAY', 'DINE_IN'] as const).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={cart.type === t}
                onClick={() => update({ type: t, tableId: t === 'TAKEAWAY' ? null : cart.tableId })}
                className={cn(
                  'h-11 flex-1 rounded-xl border text-sm',
                  cart.type === t ? 'border-primary bg-primary/10 font-semibold' : 'border-border',
                )}
              >
                {t === 'TAKEAWAY' ? 'Takeaway' : 'Dine-in'}
              </button>
            ))}
            {cart.type === 'DINE_IN' && (
              <Select
                aria-label="Table"
                className="h-11 w-28"
                value={cart.tableId ?? ''}
                onChange={(e) => update({ tableId: e.target.value || null })}
              >
                <option value="">Table…</option>
                {data.tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </div>

          <ul className="flex-1 divide-y divide-border overflow-y-auto" aria-label="Items">
            {cart.lines.map((l) => (
              <li key={l.key} className="flex flex-col gap-1 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">{l.name}</p>
                    {l.modifierNames.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        + {l.modifierNames.join(', ')}
                      </p>
                    )}
                    {l.notes && (
                      <p className="text-xs text-accent-foreground italic">“{l.notes}”</p>
                    )}
                  </div>
                  <p className="text-sm tabular-nums">{formatINR(l.unitPricePaise * l.quantity)}</p>
                </div>
                <div className="flex items-center justify-between">
                  <Stepper
                    label={`Quantity of ${l.name}`}
                    min={0}
                    value={l.quantity}
                    onChange={(q) =>
                      update({
                        lines:
                          q === 0
                            ? cart.lines.filter((x) => x.key !== l.key)
                            : cart.lines.map((x) => (x.key === l.key ? { ...x, quantity: q } : x)),
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const note = window.prompt('Note for the kitchen', l.notes);
                      if (note !== null)
                        update({
                          lines: cart.lines.map((x) =>
                            x.key === l.key ? { ...x, notes: note.slice(0, 140) } : x,
                          ),
                        });
                    }}
                  >
                    Note
                  </Button>
                </div>
              </li>
            ))}
            {cart.lines.length === 0 && (
              <li className="p-6 text-center text-sm text-muted-foreground">
                Tap an item to start an order.
              </li>
            )}
          </ul>

          <div className="flex flex-col gap-2 border-t border-border p-3 text-sm">
            {(cart.customerName || cart.notes) && (
              <p className="text-muted-foreground">
                {cart.customerName}
                {cart.customerName && cart.notes && ' · '}
                {cart.notes}
              </p>
            )}
            {bill instanceof BillError && <Alert>{bill.message}</Alert>}
            {money && (
              <dl className="grid grid-cols-2 gap-y-0.5" data-testid="cart-totals">
                <dt>Subtotal</dt>
                <dd className="text-right tabular-nums">{formatINR(money.subtotalPaise)}</dd>
                {money.discountPaise > 0 && (
                  <>
                    <dt>Discount</dt>
                    <dd className="text-right tabular-nums">−{formatINR(money.discountPaise)}</dd>
                  </>
                )}
                {money.serviceChargePaise > 0 && (
                  <>
                    <dt>
                      Service charge{' '}
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={() => update({ serviceCharge: false })}
                      >
                        remove
                      </button>
                    </dt>
                    <dd className="text-right tabular-nums">
                      {formatINR(money.serviceChargePaise)}
                    </dd>
                  </>
                )}
                {money.taxPaise > 0 && (
                  <>
                    <dt>GST{data.outlet.pricesIncludeTax ? ' (included)' : ''}</dt>
                    <dd className="text-right tabular-nums">{formatINR(money.taxPaise)}</dd>
                  </>
                )}
                {money.roundOffPaise !== 0 && (
                  <>
                    <dt>Round off</dt>
                    <dd className="text-right tabular-nums">{formatINR(money.roundOffPaise)}</dd>
                  </>
                )}
                <dt className="text-base font-semibold">Total</dt>
                <dd
                  className="text-right text-base font-semibold tabular-nums"
                  data-testid="cart-total"
                >
                  {formatINR(money.totalPaise)}
                </dd>
              </dl>
            )}
            <div className="grid grid-cols-4 gap-2">
              <Button variant="outline" size="sm" disabled={!cart.lines.length} onClick={hold}>
                Hold
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!cart.lines.length || !can('orders.apply_discount')}
                onClick={() => setDialog('discount')}
              >
                Discount
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDialog('customer')}>
                Customer
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!cart.lines.length}
                onClick={() => {
                  if (window.confirm('Clear this order?')) update(emptyCart());
                }}
              >
                Clear
              </Button>
            </div>
            <Button
              size="lg"
              disabled={!money || (!canPay && cart.type !== 'DINE_IN')}
              onClick={() => {
                setPayError(null);
                setDialog('payment');
              }}
              data-testid="charge"
            >
              {money ? `Charge ${formatINR(money.totalPaise)}` : 'Charge'}{' '}
              {itemCount > 0 && `· ${itemCount} item${itemCount > 1 ? 's' : ''}`}
              {cart.type === 'DINE_IN' && table ? ` · ${table.name}` : ''}
            </Button>
          </div>
        </aside>
      </div>

      <ItemDialog
        item={dialog === 'item' ? item : null}
        onClose={() => setDialog(null)}
        onAdd={(line) => {
          setCart((c) => addToCart(c, line));
          checkoutKey.current = null;
          setDialog(null);
        }}
      />
      {dialog === 'discount' && (
        <DiscountDialog
          open
          current={cart.discount}
          limitBp={data.discountLimitBp}
          onClose={() => setDialog(null)}
          onApply={(discount) => {
            update({ discount });
            setDialog(null);
          }}
        />
      )}
      {dialog === 'customer' && (
        <CustomerDialog
          open
          cart={cart}
          onClose={() => setDialog(null)}
          onSave={(patch) => {
            update(patch);
            setDialog(null);
          }}
        />
      )}
      <PaymentDialog
        open={dialog === 'payment' && (!!awaiting || !!money)}
        totalPaise={awaiting?.order.balancePaise ?? money?.totalPaise ?? 0}
        canPayLater={!awaiting && cart.type === 'DINE_IN'}
        canCash={canPay && can('payments.collect_cash')}
        canOnline={canPay && can('payments.collect_online')}
        gateway={data.onlinePayments}
        customerPhone={awaiting?.order.customerPhone ?? (cart.customerPhone || null)}
        onAsk={(ask) => void charge(null, null, { ask })}
        taxInvoice={data.outlet.docType === 'TAX_INVOICE'}
        offline={!online}
        busy={busy}
        error={payError}
        onClose={leaveAwaiting}
        onPay={(payments, buyer) => void charge(payments, buyer)}
      />
      {dialog === 'online' && awaiting && (
        <OnlineRequestDialog
          order={awaiting.order}
          ask={awaiting.ask}
          onPaid={(order) => void finish(order, null)}
          onOtherWay={() => {
            setPayError(null);
            setDialog('payment');
          }}
          onClose={leaveAwaiting}
        />
      )}
      {dialog === 'approval' && (
        <ApprovalDialog
          open
          approvers={data.approvers}
          error={approvalError}
          busy={busy}
          onClose={() => setDialog('payment')}
          onApprove={(approval) => {
            const p = pendingPayment.current;
            void charge(p?.payments ?? null, p?.buyer ?? null, { approval, ask: p?.ask });
          }}
        />
      )}
      <HeldDialog
        open={dialog === 'held'}
        held={held}
        onClose={() => setDialog(null)}
        onRecall={(h) => {
          if (cart.lines.length) hold();
          const next = loadHeld().filter((x) => x.id !== h.id);
          setHeld(next);
          saveHeld(next);
          setCart(h.cart);
          setDialog(null);
        }}
        onDiscard={(h) => {
          const next = held.filter((x) => x.id !== h.id);
          setHeld(next);
          saveHeld(next);
        }}
      />
      {dialog === 'printer' && <PrinterDialog open onClose={() => setDialog(null)} />}
      <CashMovementDialog
        open={dialog === 'cash'}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          setNotice('Cash movement saved');
          void queryClient.invalidateQueries({ queryKey: ['pos-config'] });
        }}
      />
      {dialog === 'close' && (
        <CloseShiftDialog
          open
          onClose={() => setDialog(null)}
          onClosed={() => {
            setDialog(null);
            void queryClient.invalidateQueries({ queryKey: ['pos-config'] });
          }}
        />
      )}
      <Dialog
        open={dialog === 'done' && !!done}
        onClose={() => setDialog(null)}
        title={done?.offline ? 'Saved offline' : 'Order placed'}
        footer={
          <>
            {done?.receipt && (
              <Button
                variant="outline"
                onClick={() => void printReceipt({ ...done.receipt!, duplicate: true })}
              >
                Print again
              </Button>
            )}
            <Button onClick={() => setDialog(null)} autoFocus>
              New order
            </Button>
          </>
        }
      >
        {done && (
          <div
            className="flex flex-col items-center gap-2 py-4 text-center"
            data-testid="order-done"
          >
            <p className="text-sm text-muted-foreground">{done.offline ? 'Bill' : 'Order'}</p>
            <p className="text-3xl font-bold">{done.order}</p>
            {done.pickupCode && (
              <p>
                Pickup code{' '}
                <span
                  className="font-mono text-2xl font-bold tracking-widest"
                  data-testid="done-code"
                >
                  {done.pickupCode}
                </span>
              </p>
            )}
            {done.changePaise > 0 && (
              <p className="text-xl font-semibold text-success" data-testid="done-change">
                Give change {formatINR(done.changePaise)}
              </p>
            )}
            {done.offline && (
              <p className="text-sm text-muted-foreground">
                It will be sent when the connection is back.
              </p>
            )}
            {!done.receipt && !done.offline && (
              <p className="text-sm text-muted-foreground">
                Unpaid · settle it from Orders when the table asks for the bill.
              </p>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
