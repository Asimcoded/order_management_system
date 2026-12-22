'use client';

import {
  PO_STATUS_LABELS,
  UNIT_LABELS,
  baseUnitOf,
  formatINR,
  roundQuantity,
  type PurchaseOrderDto,
  type PurchaseOrderStatus,
  type SupplierDto,
  type Unit,
} from '@brewops/shared';
import { Alert, Badge, Button, Card, Field, Input, Select } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Dialog } from '@/components/dialog';
import { parseRupees, rupeesText } from '@/components/menu-bits';
import { PageHeader, Spinner } from '@/components/no-access';
import {
  LinesEditor,
  QuantityInput,
  emptyLine,
  parseQuantity,
  readLines,
  type Line,
} from '@/components/stock-bits';
import { api, del, errorMessage, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { printHtml } from '@/lib/printer';
import { purchaseOrderHtml, whatsappUrl } from '@/lib/purchase-order';
import { formatBillTime } from '@/lib/receipt';
import { useAction, useIngredients, useSuppliers } from '@/lib/stock';

const TONES: Record<PurchaseOrderStatus, 'neutral' | 'primary' | 'warning' | 'success'> = {
  DRAFT: 'neutral',
  SENT: 'primary',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'neutral',
};
const WIDE = 'w-[min(48rem,calc(100vw-2rem))]';

/** Purchase orders and suppliers (TASKS P6-07). */
export default function PurchasingPage() {
  const { outletId, can } = useAuth();
  const orders = useQuery({
    queryKey: ['stock', 'purchase-orders', outletId],
    queryFn: () => api<PurchaseOrderDto[]>('/inventory/purchase-orders'),
    enabled: !!outletId,
  });
  const suppliers = useSuppliers();
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<PurchaseOrderDto | 'new' | null>(null);
  const [supplier, setSupplier] = useState<SupplierDto | 'new' | null>(null);
  const open = orders.data?.find((o) => o.id === openId);

  if (orders.isLoading || suppliers.isLoading) return <Spinner />;
  const failed = orders.error ?? suppliers.error;
  if (failed) return <Alert>{errorMessage(failed)}</Alert>;
  return (
    <>
      <PageHeader
        title="Purchasing"
        description="Order from suppliers and receive what arrives. For a quick buy, use “Stock in” under Live stock."
        actions={
          !!suppliers.data?.length && (
            <Button onClick={() => setEditing('new')}>New purchase order</Button>
          )
        }
      />
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Order</th>
              <th className="px-4 py-3 font-medium">Supplier</th>
              <th className="px-4 py-3 font-medium">Items</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {orders.data?.map((o) => (
              <tr key={o.id}>
                <td className="px-4 py-2 whitespace-nowrap">
                  <button
                    type="button"
                    className="font-medium underline underline-offset-2"
                    onClick={() => setOpenId(o.id)}
                  >
                    {o.number}
                  </button>
                  <p className="text-xs text-muted-foreground">{formatBillTime(o.createdAt)}</p>
                </td>
                <td className="px-4 py-2">{o.supplier.name}</td>
                <td className="px-4 py-2">{o.lines.map((l) => l.name).join(', ')}</td>
                <td className="px-4 py-2 whitespace-nowrap">
                  <Badge tone={TONES[o.status]}>{PO_STATUS_LABELS[o.status]}</Badge>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{formatINR(o.totalPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!orders.data?.length && (
          <p className="p-4 text-sm text-muted-foreground">
            {suppliers.data?.length
              ? 'No purchase orders yet.'
              : 'Add a supplier below, then make your first purchase order.'}
          </p>
        )}
      </Card>

      <div className="mt-8 mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Suppliers</h2>
        {can('inventory.manage_suppliers') && (
          <Button size="sm" variant="outline" onClick={() => setSupplier('new')}>
            New supplier
          </Button>
        )}
      </div>
      <Card className="divide-y divide-border">
        {suppliers.data?.map((s) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <div className="flex-1">
              <p className="font-medium">{s.name}</p>
              <p className="text-muted-foreground">
                {[s.phone, s.email, s.gstin, s.notes].filter(Boolean).join(' · ')}
              </p>
            </div>
            {can('inventory.manage_suppliers') && (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Edit ${s.name}`}
                onClick={() => setSupplier(s)}
              >
                Edit
              </Button>
            )}
          </div>
        ))}
        {!suppliers.data?.length && (
          <p className="p-4 text-sm text-muted-foreground">No suppliers yet.</p>
        )}
      </Card>

      {open && !editing && (
        <OrderDialog
          key={`${open.id}-${open.version}`}
          order={open}
          onEdit={() => setEditing(open)}
          onClose={() => setOpenId(null)}
        />
      )}
      {editing && (
        <EditOrderDialog
          order={editing === 'new' ? null : editing}
          suppliers={suppliers.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(id) => {
            setEditing(null);
            setOpenId(id);
          }}
        />
      )}
      {supplier && (
        <SupplierDialog
          supplier={supplier === 'new' ? null : supplier}
          onClose={() => setSupplier(null)}
        />
      )}
    </>
  );
}

interface OrderLine extends Line {
  price: string;
}

function EditOrderDialog({
  order,
  suppliers,
  onClose,
  onSaved,
}: {
  order: PurchaseOrderDto | null;
  suppliers: SupplierDto[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const ingredients = useIngredients();
  const blank = (): OrderLine => ({ ...emptyLine(), unit: 'KG', price: '' });
  const [supplierId, setSupplierId] = useState(order?.supplier.id ?? suppliers[0]?.id ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [lines, setLines] = useState<OrderLine[]>(
    order?.lines.map((l) => ({
      ingredientId: l.ingredientId,
      quantity: String(l.quantity),
      unit: l.unit,
      price: rupeesText(l.pricePaise),
    })) ?? [blank()],
  );
  const { busy, error, setError, run } = useAction();

  async function save() {
    const read = readLines(lines);
    if (typeof read === 'string') return setError(read);
    const priced = read.map(({ price, ...l }) => ({ ...l, pricePaise: parseRupees(price) }));
    if (priced.some((l) => l.pricePaise == null)) return setError('Enter a price in every row');
    const body = { supplierId, notes, lines: priced };
    let saved: PurchaseOrderDto | undefined;
    const done = await run(async () => {
      saved = order
        ? await put<PurchaseOrderDto>(`/inventory/purchase-orders/${order.id}`, body)
        : await post<PurchaseOrderDto>('/inventory/purchase-orders', body);
    });
    if (done && saved) onSaved(saved.id);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={order ? `Edit ${order.number}` : 'New purchase order'}
      className={WIDE}
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Save draft
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Supplier" htmlFor="po-supplier">
          <Select
            id="po-supplier"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <LinesEditor
          lines={lines}
          onChange={setLines}
          ingredients={ingredients.data ?? []}
          blank={blank}
          extra={(line, update, i) => (
            <label className="flex items-center gap-1 text-sm">
              ₹
              <Input
                aria-label={`Ingredient ${i + 1} price`}
                inputMode="decimal"
                className="w-24 text-right"
                value={line.price}
                onChange={(e) => update({ price: e.target.value })}
              />
              <span className="w-12 text-muted-foreground">/ {UNIT_LABELS[line.unit]}</span>
            </label>
          )}
        />
        <Field label="Note for the supplier" htmlFor="po-notes">
          <Input
            id="po-notes"
            maxLength={300}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function OrderDialog({
  order,
  onEdit,
  onClose,
}: {
  order: PurchaseOrderDto;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { me } = useAuth();
  const cafe = me?.tenant?.name ?? '';
  const { busy, error, setError, run } = useAction();
  const [receiving, setReceiving] = useState(false);
  const [reference, setReference] = useState('');
  const [arrived, setArrived] = useState(
    order.lines.map((l) => ({
      ...l,
      open: roundQuantity(l.quantity - l.received),
      text: String(roundQuantity(l.quantity - l.received)),
      as: l.unit as Unit,
    })),
  );
  const waiting = order.status === 'SENT' || order.status === 'PARTIALLY_RECEIVED';
  const act = (action: string) =>
    run(() => post(`/inventory/purchase-orders/${order.id}/${action}`));
  const whatsapp = whatsappUrl(order, cafe);

  async function receive() {
    const lines: { ingredientId: string; quantity: number; unit: Unit }[] = [];
    for (const a of arrived.filter((x) => x.open > 0)) {
      const quantity = a.text.trim() ? parseQuantity(a.text) : 0;
      if (quantity === null) return setError(`Enter how much ${a.name} arrived`);
      if (quantity > 0) lines.push({ ingredientId: a.ingredientId, quantity, unit: a.as });
    }
    if (!lines.length) return setError('Enter what arrived');
    await run(() =>
      post(`/inventory/purchase-orders/${order.id}/receive`, {
        version: order.version,
        reference,
        lines,
      }),
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${order.number} · ${order.supplier.name}`}
      className={WIDE}
      footer={
        receiving ? (
          <>
            <Button variant="ghost" onClick={() => setReceiving(false)}>
              Back
            </Button>
            <Button onClick={() => void receive()} disabled={busy}>
              Add to stock
            </Button>
          </>
        ) : (
          <>
            {(order.status === 'DRAFT' || waiting) && (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                disabled={busy}
                onClick={() =>
                  confirm(
                    order.status === 'PARTIALLY_RECEIVED'
                      ? 'Stop waiting for the rest of this order?'
                      : 'Cancel this order?',
                  ) && void act('cancel')
                }
              >
                {order.status === 'PARTIALLY_RECEIVED' ? 'Cancel the rest' : 'Cancel order'}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => void printHtml(purchaseOrderHtml(order, cafe))}
            >
              Print / PDF
            </Button>
            {order.status === 'DRAFT' && (
              <>
                <Button variant="outline" onClick={onEdit}>
                  Edit
                </Button>
                <Button disabled={busy} onClick={() => void act('send')}>
                  Mark as sent
                </Button>
              </>
            )}
            {waiting && <Button onClick={() => setReceiving(true)}>Receive goods</Button>}
          </>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={TONES[order.status]}>{PO_STATUS_LABELS[order.status]}</Badge>
          <span className="text-muted-foreground">
            {[formatBillTime(order.createdAt), order.createdBy].filter(Boolean).join(' · ')}
          </span>
          {whatsapp && order.status !== 'CANCELLED' && order.status !== 'RECEIVED' && (
            <a
              href={whatsapp}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline underline-offset-2"
            >
              Open in WhatsApp
            </a>
          )}
        </div>
        {receiving ? (
          <>
            <p className="text-muted-foreground">
              Change the amounts if less arrived. You can receive the rest later.
            </p>
            {arrived.map(
              (a, i) =>
                a.open > 0 && (
                  <div key={a.ingredientId} className="flex items-center justify-between gap-3">
                    <span>
                      {a.name}
                      <span className="block text-xs text-muted-foreground">
                        {a.open} {UNIT_LABELS[a.unit]} expected
                      </span>
                    </span>
                    <QuantityInput
                      label={`Arrived ${a.name}`}
                      base={baseUnitOf(a.unit)}
                      quantity={a.text}
                      unit={a.as}
                      onChange={(v) =>
                        setArrived(
                          arrived.map((x, j) =>
                            j === i ? { ...x, text: v.quantity, as: v.unit } : x,
                          ),
                        )
                      }
                    />
                  </div>
                ),
            )}
            <Field label="Supplier’s bill number" htmlFor="po-reference">
              <Input
                id="po-reference"
                maxLength={40}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </Field>
          </>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 font-medium">Item</th>
                  <th className="py-2 text-right font-medium">Ordered</th>
                  <th className="py-2 text-right font-medium">Received</th>
                  <th className="py-2 text-right font-medium">Price</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {order.lines.map((l) => (
                  <tr key={l.ingredientId}>
                    <td className="py-2">{l.name}</td>
                    <td className="py-2 text-right">
                      {l.quantity} {UNIT_LABELS[l.unit]}
                    </td>
                    <td className="py-2 text-right">
                      {l.received} {UNIT_LABELS[l.unit]}
                    </td>
                    <td className="py-2 text-right">{formatINR(l.pricePaise)}</td>
                    <td className="py-2 text-right">{formatINR(l.totalPaise)}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="py-2" colSpan={4}>
                    Total
                  </td>
                  <td className="py-2 text-right">{formatINR(order.totalPaise)}</td>
                </tr>
              </tbody>
            </table>
            {order.notes && <p className="mt-2 text-muted-foreground">{order.notes}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function SupplierDialog({
  supplier,
  onClose,
}: {
  supplier: SupplierDto | null;
  onClose: () => void;
}) {
  const { busy, error, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const value = (key: string) => String(f.get(key) ?? '').trim() || null;
    const body = {
      name: value('name'),
      phone: value('phone'),
      email: value('email'),
      gstin: value('gstin'),
      notes: value('notes'),
    };
    const done = await run(() =>
      supplier
        ? put(`/inventory/suppliers/${supplier.id}`, body)
        : post('/inventory/suppliers', body),
    );
    if (done) onClose();
  }

  async function archive() {
    if (!supplier || !confirm(`Archive “${supplier.name}”?`)) return;
    if (await run(() => del(`/inventory/suppliers/${supplier.id}`))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={supplier?.name ?? 'New supplier'}
      footer={
        <>
          {supplier && (
            <Button variant="ghost" className="mr-auto text-danger" onClick={() => void archive()}>
              Archive
            </Button>
          )}
          <Button type="submit" form="supplier-form" disabled={busy}>
            {supplier ? 'Save' : 'Add supplier'}
          </Button>
        </>
      }
    >
      <form id="supplier-form" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Name" htmlFor="sup-name">
          <Input id="sup-name" name="name" required maxLength={80} defaultValue={supplier?.name} />
        </Field>
        <Field label="Mobile number" htmlFor="sup-phone" hint="For sending orders on WhatsApp">
          <Input id="sup-phone" name="phone" type="tel" defaultValue={supplier?.phone ?? ''} />
        </Field>
        <Field label="Email" htmlFor="sup-email">
          <Input id="sup-email" name="email" type="email" defaultValue={supplier?.email ?? ''} />
        </Field>
        <Field label="GSTIN" htmlFor="sup-gstin">
          <Input id="sup-gstin" name="gstin" maxLength={15} defaultValue={supplier?.gstin ?? ''} />
        </Field>
        <Field label="Notes" htmlFor="sup-notes">
          <Input id="sup-notes" name="notes" maxLength={300} defaultValue={supplier?.notes ?? ''} />
        </Field>
      </form>
    </Dialog>
  );
}
