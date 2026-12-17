'use client';

import {
  formatINR,
  phoneSchema,
  type DiscountInput,
  type PosConfigDto,
  type PublicMenuItemDto,
} from '@brewops/shared';
import { Alert, Button, Checkbox, Field, Input, Select, cn } from '@brewops/ui';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { parseRupees } from '@/components/menu-bits';
import { cartLine, type Cart, type CartLine, type HeldCart } from '@/lib/pos';
import { loadPrinterSettings, savePrinterSettings, type PrinterSettings } from '@/lib/printer';

/** Size and add-ons for an item (TASKS P3-05) */
export function ItemDialog({
  item,
  onClose,
  onAdd,
}: {
  item: PublicMenuItemDto | null;
  onClose: () => void;
  onAdd: (line: CartLine) => void;
}) {
  return (
    <Dialog open={!!item} onClose={onClose} title={item?.name ?? ''}>
      {item && <ItemOptions key={item.id} item={item} onAdd={onAdd} />}
    </Dialog>
  );
}

function ItemOptions({
  item,
  onAdd,
}: {
  item: PublicMenuItemDto;
  onAdd: (line: CartLine) => void;
}) {
  const [variantId, setVariantId] = useState<string | null>(
    item.variants.find((v) => v.isAvailable)?.id ?? null,
  );
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');

  const modifierIds = Object.values(chosen).flat();
  const preview = cartLine(item, variantId, modifierIds);
  const missing = item.modifierGroups.find((g) => (chosen[g.id]?.length ?? 0) < g.minSelect);

  function toggle(groupId: string, id: string, max: number) {
    setChosen((prev) => {
      const current = prev[groupId] ?? [];
      if (current.includes(id)) return { ...prev, [groupId]: current.filter((x) => x !== id) };
      if (max === 1) return { ...prev, [groupId]: [id] };
      if (current.length >= max) return prev;
      return { ...prev, [groupId]: [...current, id] };
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {item.variants.length > 0 && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Size</legend>
          <div className="flex flex-wrap gap-2">
            {item.variants.map((v) => (
              <button
                key={v.id}
                type="button"
                disabled={!v.isAvailable}
                aria-pressed={variantId === v.id}
                onClick={() => setVariantId(v.id)}
                className={cn(
                  'min-h-12 rounded-xl border px-4 text-sm disabled:opacity-40',
                  variantId === v.id ? 'border-primary bg-primary/10 font-medium' : 'border-border',
                )}
              >
                {v.name} · {formatINR(v.pricePaise)}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {item.modifierGroups.map((group) => (
        <fieldset key={group.id}>
          <legend className="mb-2 text-sm font-medium">
            {group.name}{' '}
            <span className="font-normal text-muted-foreground">
              {group.minSelect > 0 ? `choose ${group.minSelect}` : 'optional'}
              {group.maxSelect > 1 ? `, up to ${group.maxSelect}` : ''}
            </span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {group.modifiers.map((m) => {
              const on = chosen[group.id]?.includes(m.id) ?? false;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={!m.isAvailable}
                  aria-pressed={on}
                  onClick={() => toggle(group.id, m.id, group.maxSelect)}
                  className={cn(
                    'min-h-12 rounded-xl border px-4 text-sm disabled:opacity-40',
                    on ? 'border-primary bg-primary/10 font-medium' : 'border-border',
                  )}
                >
                  {m.name}
                  {m.pricePaise > 0 && ` +${formatINR(m.pricePaise)}`}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      <Field label="Note for the kitchen" htmlFor="item-note">
        <Input
          id="item-note"
          maxLength={140}
          value={notes}
          placeholder="e.g. extra hot, no sugar"
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
      <div className="flex items-center justify-between gap-3">
        <Stepper value={quantity} onChange={setQuantity} label="Quantity" />
        <Button
          size="lg"
          disabled={!!missing || (item.variants.length > 0 && !variantId)}
          onClick={() => onAdd({ ...preview, quantity, notes })}
        >
          Add · {formatINR(preview.unitPricePaise * quantity)}
        </Button>
      </div>
      {missing && (
        <p className="text-sm text-muted-foreground">Choose {missing.name.toLowerCase()} first.</p>
      )}
    </div>
  );
}

export function Stepper({
  value,
  onChange,
  label,
  min = 1,
  max = 99,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  min?: number;
  max?: number;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <Button
        variant="outline"
        className="size-11 px-0"
        aria-label="Fewer"
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </Button>
      <span className="w-8 text-center font-medium tabular-nums" aria-live="polite">
        {value}
      </span>
      <Button
        variant="outline"
        className="size-11 px-0"
        aria-label="More"
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </Button>
    </div>
  );
}

/** Bill discount: percent or flat, with a reason (TASKS P3-09) */
export function DiscountDialog({
  open,
  current,
  limitBp,
  onClose,
  onApply,
}: {
  open: boolean;
  current: DiscountInput | null;
  limitBp: number | null;
  onClose: () => void;
  onApply: (discount: DiscountInput | null) => void;
}) {
  const [type, setType] = useState<'PERCENT' | 'FLAT'>(current?.type ?? 'PERCENT');
  const [value, setValue] = useState(
    current ? String(current.type === 'PERCENT' ? current.value / 100 : current.value / 100) : '',
  );
  const [reason, setReason] = useState(current?.reason ?? '');
  const [error, setError] = useState<string | null>(null);

  function apply() {
    let amount: number;
    if (type === 'PERCENT') {
      const percent = Number(value);
      if (!value.trim() || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
        setError('Enter a percentage between 0 and 100');
        return;
      }
      amount = Math.round(percent * 100);
    } else {
      const paise = parseRupees(value);
      if (!paise) {
        setError('Enter an amount in rupees');
        return;
      }
      amount = paise;
    }
    onApply({ type, value: amount, reason: reason.trim() || null });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Discount"
      footer={
        <>
          {current && (
            <Button variant="outline" onClick={() => onApply(null)}>
              Remove discount
            </Button>
          )}
          <Button onClick={apply}>Apply</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex gap-2" role="radiogroup" aria-label="Discount type">
          {(['PERCENT', 'FLAT'] as const).map((t) => (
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
              {t === 'PERCENT' ? 'Percent (%)' : 'Amount (₹)'}
            </button>
          ))}
        </div>
        <Field label={type === 'PERCENT' ? 'Discount %' : 'Discount ₹'} htmlFor="discount-value">
          <Input
            id="discount-value"
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus
          />
        </Field>
        <Field label="Reason" htmlFor="discount-reason">
          <Input
            id="discount-reason"
            maxLength={120}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <p className="text-sm text-muted-foreground">
          {limitBp === null
            ? 'You can give any discount.'
            : `Up to ${limitBp / 100}% without a manager; more needs a manager’s PIN.`}
        </p>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

/** Customer name/phone (with consent, DPDP Act), table and order note */
export function CustomerDialog({
  open,
  cart,
  onClose,
  onSave,
}: {
  open: boolean;
  cart: Cart;
  onClose: () => void;
  onSave: (patch: Partial<Cart>) => void;
}) {
  const [name, setName] = useState(cart.customerName);
  const [phone, setPhone] = useState(cart.customerPhone);
  const [consent, setConsent] = useState(cart.customerConsent);
  const [notes, setNotes] = useState(cart.notes);
  const [error, setError] = useState<string | null>(null);

  function save() {
    if (phone.trim() && !phoneSchema.safeParse(phone.trim()).success) {
      setError('Enter a 10-digit mobile number');
      return;
    }
    if (phone.trim() && !consent) {
      setError('Ask the customer before saving their phone number');
      return;
    }
    onSave({
      customerName: name,
      customerPhone: phone,
      customerConsent: consent && !!phone.trim(),
      notes,
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Customer & note"
      footer={<Button onClick={save}>Save</Button>}
    >
      <div className="flex flex-col gap-4">
        <Field label="Name (called out at pickup)" htmlFor="customer-name">
          <Input
            id="customer-name"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Mobile number" htmlFor="customer-phone">
          <Input
            id="customer-phone"
            inputMode="tel"
            maxLength={14}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        {phone.trim() && (
          <label className="flex items-start gap-3 text-sm">
            <Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            The customer agreed that we keep their number for this order and updates.
          </label>
        )}
        <Field label="Note for the whole order" htmlFor="order-note">
          <Input
            id="order-note"
            maxLength={200}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

/** A manager approves a discount above the cashier's limit with their PIN (TC-ORD-11) */
export function ApprovalDialog({
  open,
  approvers,
  error,
  busy,
  onClose,
  onApprove,
}: {
  open: boolean;
  approvers: PosConfigDto['approvers'];
  error: string | null;
  busy: boolean;
  onClose: () => void;
  onApprove: (approval: { userId: string; pin: string }) => void;
}) {
  const [userId, setUserId] = useState(approvers[0]?.id ?? '');
  const [pin, setPin] = useState('');
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Manager approval"
      footer={
        <Button
          disabled={!userId || pin.length < 4 || busy}
          onClick={() => onApprove({ userId, pin })}
        >
          {busy ? 'Checking…' : 'Approve'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          This discount is above your limit. A manager approves it with their PIN.
        </p>
        {approvers.length === 0 ? (
          <Alert>No one who can approve discounts has a PIN set at this outlet.</Alert>
        ) : (
          <>
            <Field label="Manager" htmlFor="approver">
              <Select id="approver" value={userId} onChange={(e) => setUserId(e.target.value)}>
                {approvers.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Manager’s PIN" htmlFor="approver-pin">
              <Input
                id="approver-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
          </>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

export function HeldDialog({
  open,
  held,
  onClose,
  onRecall,
  onDiscard,
}: {
  open: boolean;
  held: HeldCart[];
  onClose: () => void;
  onRecall: (held: HeldCart) => void;
  onDiscard: (held: HeldCart) => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Held orders">
      {held.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing on hold.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {held.map((h) => (
            <li key={h.id} className="flex items-center justify-between gap-3 py-3">
              <div>
                <p className="font-medium">{h.label}</p>
                <p className="text-sm text-muted-foreground">
                  {h.cart.lines.reduce((s, l) => s + l.quantity, 0)} items · held{' '}
                  {new Date(h.heldAt).toLocaleTimeString('en-IN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => onDiscard(h)}>
                  Discard
                </Button>
                <Button size="sm" onClick={() => onRecall(h)}>
                  Recall
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function PrinterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [settings, setSettings] = useState<PrinterSettings>(loadPrinterSettings);
  const change = (patch: Partial<PrinterSettings>) => setSettings((s) => ({ ...s, ...patch }));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Printer"
      footer={
        <Button
          onClick={() => {
            savePrinterSettings(settings);
            onClose();
          }}
        >
          Save
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <Field label="Print with" htmlFor="printer-mode">
          <Select
            id="printer-mode"
            value={settings.mode}
            onChange={(e) => change({ mode: e.target.value as PrinterSettings['mode'] })}
          >
            <option value="browser">Browser print dialog (any printer)</option>
            <option value="qz">Thermal printer through QZ Tray (ESC/POS)</option>
          </Select>
        </Field>
        {settings.mode === 'qz' && (
          <>
            <Field
              label="Printer name"
              htmlFor="printer-name"
              hint="Leave empty for this computer’s default printer. QZ Tray must be running."
            >
              <Input
                id="printer-name"
                value={settings.printerName}
                onChange={(e) => change({ printerName: e.target.value })}
              />
            </Field>
            <label className="flex items-center gap-3">
              <Checkbox
                checked={settings.openDrawer}
                onChange={(e) => change({ openDrawer: e.target.checked })}
              />
              Open the cash drawer on cash payments
            </label>
          </>
        )}
        <label className="flex items-center gap-3">
          <Checkbox
            checked={settings.printKot}
            onChange={(e) => change({ printKot: e.target.checked })}
          />
          Print a kitchen ticket (KOT) for every order
        </label>
      </div>
    </Dialog>
  );
}
