'use client';

import {
  calculateBill,
  discountBp,
  formatOfflineInvoiceNumber,
  type Bill,
  type CreateOrderInput,
  type DiscountInput,
  type OrderDto,
  type PosConfigDto,
  type PublicMenuItemDto,
} from '@brewops/shared';
import { createStore, get, set, update } from 'idb-keyval';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api, isNetworkError, post } from './api';
import { useAuth } from './auth';
import type { ReceiptData } from './receipt';

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export interface CartLine {
  /** Local id (the same item twice with different options is two lines) */
  key: string;
  menuItemId: string;
  variantId: string | null;
  modifierIds: string[];
  quantity: number;
  notes: string;
  /** Shown on the cart; the server prices the order again */
  name: string;
  modifierNames: string[];
  unitPricePaise: number;
}

export interface Cart {
  lines: CartLine[];
  type: 'TAKEAWAY' | 'DINE_IN';
  tableId: string | null;
  customerName: string;
  customerPhone: string;
  customerConsent: boolean;
  notes: string;
  discount: DiscountInput | null;
  serviceCharge: boolean;
}

export const emptyCart = (): Cart => ({
  lines: [],
  type: 'TAKEAWAY',
  tableId: null,
  customerName: '',
  customerPhone: '',
  customerConsent: false,
  notes: '',
  discount: null,
  serviceCharge: true,
});

export function cartLine(
  item: PublicMenuItemDto,
  variantId: string | null,
  modifierIds: string[],
): CartLine {
  const variant = item.variants.find((v) => v.id === variantId) ?? null;
  const modifiers = item.modifierGroups
    .flatMap((g) => g.modifiers)
    .filter((m) => modifierIds.includes(m.id));
  return {
    key: crypto.randomUUID(),
    menuItemId: item.id,
    variantId,
    modifierIds,
    quantity: 1,
    notes: '',
    name: variant ? `${item.name} (${variant.name})` : item.name,
    modifierNames: modifiers.map((m) => m.name),
    unitPricePaise:
      (variant?.pricePaise ?? item.pricePaise) + modifiers.reduce((s, m) => s + m.pricePaise, 0),
  };
}

/** Same item with the same options → one line with a higher quantity */
export function addToCart(cart: Cart, line: CartLine): Cart {
  const same = cart.lines.find(
    (l) =>
      l.menuItemId === line.menuItemId &&
      l.variantId === line.variantId &&
      !l.notes &&
      [...l.modifierIds].sort().join() === [...line.modifierIds].sort().join(),
  );
  if (same) {
    return {
      ...cart,
      lines: cart.lines.map((l) =>
        l === same ? { ...l, quantity: Math.min(99, l.quantity + 1) } : l,
      ),
    };
  }
  return { ...cart, lines: [...cart.lines, line] };
}

/** The bill as the server will make it (same shared engine), for the cart and offline bills */
export function cartBill(cart: Cart, config: PosConfigDto): Bill {
  return calculateBill({
    lines: cart.lines.map((l) => ({
      quantity: l.quantity,
      unitPricePaise: l.unitPricePaise,
      taxRateBp: config.itemTax[l.menuItemId]?.rateBp ?? 0,
    })),
    pricesIncludeTax: config.outlet.pricesIncludeTax,
    registration: config.outlet.registration,
    discount: cart.discount,
    serviceChargeBp: cart.serviceCharge ? config.outlet.serviceChargeBp : 0,
    serviceChargeTaxRateBp: config.outlet.serviceChargeTaxRateBp,
  });
}

export function needsApproval(bill: Bill, config: PosConfigDto): boolean {
  if (!bill.discountPaise) return false;
  const limit = config.discountLimitBp;
  return limit !== null && discountBp(bill.subtotalPaise, bill.discountPaise) > limit;
}

export function orderBody(cart: Cart): CreateOrderInput {
  return {
    type: cart.type,
    tableId: cart.type === 'DINE_IN' ? cart.tableId : null,
    customerName: cart.customerName.trim() || null,
    customerPhone: cart.customerPhone.trim() || null,
    customerConsent: cart.customerConsent,
    notes: cart.notes.trim() || null,
    lines: cart.lines.map((l) => ({
      menuItemId: l.menuItemId,
      variantId: l.variantId,
      modifierIds: l.modifierIds,
      quantity: l.quantity,
      notes: l.notes.trim() || null,
    })),
    discount: cart.discount,
    serviceCharge: cart.serviceCharge,
    awaitOnline: false,
  };
}

/** Whether this register can show a UPI QR or send a payment link (gateway and open shift) */
export function useOnlinePayments(): boolean {
  const { can } = useAuth();
  const config = useQuery({
    queryKey: ['pos-config'],
    queryFn: () => api<PosConfigDto>('/pos/config'),
    enabled: can('pos.access') && can('payments.collect_online'),
  });
  return !!config.data?.onlinePayments && !!config.data.shift;
}

// ---------------------------------------------------------------------------
// Held carts (hold / recall)
// ---------------------------------------------------------------------------

export interface HeldCart {
  id: string;
  label: string;
  heldAt: string;
  cart: Cart;
}

const HELD_KEY = 'brewops:pos:held';

export function loadHeld(): HeldCart[] {
  try {
    return JSON.parse(localStorage.getItem(HELD_KEY) ?? '[]') as HeldCart[];
  } catch {
    return [];
  }
}

export function saveHeld(held: HeldCart[]): void {
  localStorage.setItem(HELD_KEY, JSON.stringify(held));
}

// ---------------------------------------------------------------------------
// Offline billing (TASKS P3-14)
// ---------------------------------------------------------------------------

const store = typeof indexedDB === 'undefined' ? undefined : createStore('brewops-pos', 'kv');

export interface QueuedBill {
  id: string;
  body: CreateOrderInput;
  receipt: ReceiptData;
  queuedAt: string;
  /** Set when the server refused it; a manager looks at it */
  error: string | null;
}

/** The menu, prices and series are kept so the register can still bill offline */
export const cacheConfig = (config: PosConfigDto) => set('config', config, store);
export const cachedConfig = () => get<PosConfigDto>('config', store);

export async function queuedBills(): Promise<QueuedBill[]> {
  return (await get<QueuedBill[]>('queue', store)) ?? [];
}

/**
 * Next number in this register's own series (e.g. MG1T1/2627/00012). Never reused: the
 * counter only goes up, and starts after the highest number the server has seen.
 */
export async function nextOfflineNumber(config: PosConfigDto): Promise<string> {
  const series = config.offlineSeries;
  if (!series || !config.device) throw new Error('This screen isn’t a registered register');
  const key = `seq:${series.series}:${series.financialYear}`;
  let next = 0;
  await update<number>(
    key,
    (last) => {
      next = Math.max(last ?? 0, series.lastNumber) + 1;
      return next;
    },
    store,
  );
  return formatOfflineInvoiceNumber(
    config.outlet.invoicePrefix,
    config.device.code,
    series.financialYear,
    next,
  );
}

export async function queueBill(bill: QueuedBill): Promise<void> {
  await update<QueuedBill[]>('queue', (queue) => [...(queue ?? []), bill], store);
}

/**
 * Sends queued offline bills, oldest first. Stops at the first network failure (still
 * offline); a bill the server refuses is kept with its error for a manager.
 */
export async function syncQueue(): Promise<{ sent: OrderDto[]; failed: number; pending: number }> {
  const sent: OrderDto[] = [];
  for (const bill of await queuedBills()) {
    if (bill.error) continue;
    try {
      const order = await post<OrderDto>('/orders', bill.body);
      sent.push(order);
      await update<QueuedBill[]>('queue', (q) => (q ?? []).filter((b) => b.id !== bill.id), store);
    } catch (error) {
      if (isNetworkError(error)) break;
      if (error instanceof ApiError && error.status >= 500) break;
      if (error instanceof ApiError && error.status === 401) break;
      const message = error instanceof Error ? error.message : 'Refused';
      await update<QueuedBill[]>(
        'queue',
        (q) => (q ?? []).map((b) => (b.id === bill.id ? { ...b, error: message } : b)),
        store,
      );
    }
  }
  const left = await queuedBills();
  return {
    sent,
    failed: left.filter((b) => b.error).length,
    pending: left.filter((b) => !b.error).length,
  };
}

/** A refused bill a manager has dealt with (e.g. re-entered it) */
export async function dropQueuedBill(id: string): Promise<void> {
  await update<QueuedBill[]>('queue', (q) => (q ?? []).filter((b) => b.id !== id), store);
}
