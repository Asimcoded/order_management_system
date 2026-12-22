'use client';

import {
  formatINR,
  gstinSchema,
  phoneSchema,
  quickCashAmounts,
  type BuyerInput,
  type TenderInput,
} from '@brewops/shared';
import { Alert, Button, Checkbox, Field, Input, cn } from '@brewops/ui';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { methodLabel } from '@/lib/receipt';
import type { OnlineAsk } from './online-request';

type Method = TenderInput['method'] | OnlineAsk['kind'];
const LABELS: Partial<Record<Method, string>> = {
  QR: 'UPI QR',
  LINK: 'Payment link',
  UPI: 'UPI (own QR)',
};

/**
 * Taking payment (TASKS P3-06): cash with a keypad and quick amounts (change shown), UPI or
 * card with a reference, split across methods, or pay later for dine-in.
 */
export function PaymentDialog({
  open,
  totalPaise,
  canPayLater,
  canCash,
  canOnline,
  gateway,
  customerPhone,
  onAsk,
  taxInvoice,
  offline,
  busy,
  error,
  onClose,
  onPay,
}: {
  open: boolean;
  totalPaise: number;
  canPayLater: boolean;
  canCash: boolean;
  canOnline: boolean;
  /** Razorpay is connected: UPI QR on the screen, or a payment link */
  gateway: boolean;
  customerPhone: string | null;
  onAsk: (ask: OnlineAsk) => void;
  /** B2B GSTIN only goes on a Tax Invoice */
  taxInvoice: boolean;
  offline: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onPay: (payments: TenderInput[] | null, buyer: BuyerInput | null) => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Payment · ${formatINR(totalPaise)}`}
      className="w-[min(40rem,calc(100vw-2rem))]"
    >
      {open && (
        <PaymentForm
          key={totalPaise}
          {...{
            totalPaise,
            canPayLater,
            canCash,
            canOnline,
            gateway,
            customerPhone,
            onAsk,
            taxInvoice,
            offline,
            busy,
            error,
            onPay,
          }}
        />
      )}
    </Dialog>
  );
}

function PaymentForm({
  totalPaise,
  canPayLater,
  canCash,
  canOnline,
  gateway,
  customerPhone,
  onAsk,
  taxInvoice,
  offline,
  busy,
  error,
  onPay,
}: {
  totalPaise: number;
  canPayLater: boolean;
  canCash: boolean;
  canOnline: boolean;
  /** Razorpay is connected: UPI QR on the screen, or a payment link */
  gateway: boolean;
  customerPhone: string | null;
  onAsk: (ask: OnlineAsk) => void;
  taxInvoice: boolean;
  offline: boolean;
  busy: boolean;
  error: string | null;
  onPay: (payments: TenderInput[] | null, buyer: BuyerInput | null) => void;
}) {
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const methods = [
    ...(canCash ? ['CASH'] : []),
    // The whole bill at once; the gateway confirms it, so nothing is typed in
    ...(canOnline && gateway && !offline && !tenders.length ? ['QR', 'LINK'] : []),
    ...(canOnline && !offline ? ['UPI', 'CARD'] : []),
  ] as Method[];
  const [method, setMethod] = useState<Method>(methods[0] ?? 'CASH');
  const [phone, setPhone] = useState(customerPhone ?? '');
  const paid = tenders.reduce((s, t) => s + t.amountPaise, 0);
  const due = totalPaise - paid;
  /** Typed as rupees */
  const [entry, setEntry] = useState('');
  const [reference, setReference] = useState('');
  const [b2b, setB2b] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [gstin, setGstin] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const entered = entry ? Math.round(Number(entry) * 100) : null;
  const cashGiven = method === 'CASH' ? (entered ?? due) : null;
  const change = cashGiven !== null && cashGiven > due ? cashGiven - due : 0;

  function buyer(): BuyerInput | null | false {
    if (!b2b) return null;
    const parsed = gstinSchema.safeParse(gstin);
    if (buyerName.trim().length < 2) {
      setProblem('Enter the business’s name');
      return false;
    }
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'Check the GSTIN');
      return false;
    }
    return { name: buyerName.trim(), gstin: parsed.data };
  }

  /** Adds the current entry; completes when nothing is left to pay */
  function take() {
    setProblem(null);
    if (method === 'QR' || method === 'LINK') {
      const number = phoneSchema.safeParse(phone);
      if (method === 'LINK' && !number.success) {
        setProblem('Enter the customer’s mobile number');
        return;
      }
      onAsk({ kind: method, phone: method === 'LINK' ? number.data! : null });
      return;
    }
    let tender: TenderInput;
    if (method === 'CASH') {
      const given = cashGiven ?? due;
      if (given <= 0) return;
      if (given >= due) {
        tender = { method, amountPaise: due, tenderedPaise: given };
      } else {
        tender = { method, amountPaise: given, tenderedPaise: given };
      }
    } else {
      const amount = Math.min(entered ?? due, due);
      if (amount <= 0) return;
      tender = { method, amountPaise: amount, reference: reference.trim() || null };
    }
    const next = [...tenders, tender];
    const left = totalPaise - next.reduce((s, t) => s + t.amountPaise, 0);
    setEntry('');
    setReference('');
    if (left > 0) {
      setTenders(next);
      return;
    }
    const b = buyer();
    if (b === false) {
      setTenders(next);
      return;
    }
    onPay(next, b);
  }

  function key(k: string) {
    setEntry((e) => {
      if (k === 'C') return '';
      if (k === '⌫') return e.slice(0, -1);
      if (k === '.' && e.includes('.')) return e;
      if (/\.\d\d$/.test(e)) return e;
      return (e + k).replace(/^0+(?=\d)/, '');
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {tenders.length > 0 && (
        <ul className="rounded-xl bg-muted p-3 text-sm" aria-label="Payments so far">
          {tenders.map((t, i) => (
            <li key={i} className="flex justify-between">
              <span>{methodLabel(t.method)}</span>
              <span>{formatINR(t.amountPaise)}</span>
            </li>
          ))}
          <li className="mt-1 flex justify-between border-t border-border pt-1 font-medium">
            <span>Left to pay</span>
            <span>{formatINR(due)}</span>
          </li>
        </ul>
      )}

      <div className="flex gap-2" role="radiogroup" aria-label="Payment method">
        {methods.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            onClick={() => {
              setMethod(m);
              setEntry('');
            }}
            className={cn(
              'min-h-12 flex-1 rounded-xl border text-sm',
              method === m ? 'border-primary bg-primary/10 font-semibold' : 'border-border',
            )}
          >
            {(gateway && LABELS[m]) || methodLabel(m)}
          </button>
        ))}
      </div>
      {offline && (
        <p className="text-sm text-muted-foreground">
          Offline: cash only. The bill is sent when the connection is back.
        </p>
      )}

      {method === 'CASH' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <div className="rounded-xl border border-border p-3 text-right">
              <p className="text-xs text-muted-foreground">Cash given</p>
              <p className="text-2xl font-semibold tabular-nums" data-testid="cash-given">
                {entry ? `₹${entry}` : formatINR(due)}
              </p>
              <p
                className={cn(
                  'text-sm',
                  change ? 'font-semibold text-success' : 'text-muted-foreground',
                )}
                data-testid="change-due"
              >
                Change {formatINR(change)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {quickCashAmounts(due).map((amount) => (
                <Button
                  key={amount}
                  variant="outline"
                  className="flex-1"
                  onClick={() => setEntry(String(amount / 100))}
                >
                  {formatINR(amount)}
                </Button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2" aria-label="Keypad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => (
              <Button
                key={k}
                variant="secondary"
                className="h-12 text-lg"
                onClick={() => key(k)}
                aria-label={k === '⌫' ? 'Delete' : k}
              >
                {k}
              </Button>
            ))}
          </div>
        </div>
      ) : method === 'QR' ? (
        <p className="py-4">The customer scans a QR on this screen with any UPI app.</p>
      ) : method === 'LINK' ? (
        <Field
          label="Customer’s mobile number"
          htmlFor="link-phone"
          hint="Razorpay texts them a link to pay by UPI or card"
        >
          <Input
            id="link-phone"
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount ₹" htmlFor="pay-amount" hint={`Left to pay ${formatINR(due)}`}>
            <Input
              id="pay-amount"
              inputMode="decimal"
              value={entry}
              placeholder={String(due / 100)}
              onChange={(e) => setEntry(e.target.value)}
            />
          </Field>
          <Field
            label={method === 'UPI' ? 'UPI reference (optional)' : 'Card slip no. (optional)'}
            htmlFor="pay-ref"
          >
            <Input
              id="pay-ref"
              maxLength={60}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </Field>
        </div>
      )}

      {taxInvoice && !offline && method !== 'QR' && method !== 'LINK' && (
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-3 text-sm">
            <Checkbox checked={b2b} onChange={(e) => setB2b(e.target.checked)} />
            Business bill (customer’s GSTIN on the invoice)
          </label>
          {b2b && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Business name" htmlFor="buyer-name">
                <Input
                  id="buyer-name"
                  maxLength={100}
                  value={buyerName}
                  onChange={(e) => setBuyerName(e.target.value)}
                />
              </Field>
              <Field label="GSTIN" htmlFor="buyer-gstin">
                <Input
                  id="buyer-gstin"
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                />
              </Field>
            </div>
          )}
        </div>
      )}

      {(problem || error) && <Alert>{problem ?? error}</Alert>}

      <div className="flex flex-wrap justify-end gap-2">
        {canPayLater && tenders.length === 0 && !offline && (
          <Button variant="outline" size="lg" disabled={busy} onClick={() => onPay(null, null)}>
            Pay later
          </Button>
        )}
        {methods.length > 0 && (
          <Button size="lg" disabled={busy} onClick={take} data-testid="take-payment">
            {busy
              ? 'Saving…'
              : method === 'QR'
                ? `Show QR · ${formatINR(due)}`
                : method === 'LINK'
                  ? `Send link · ${formatINR(due)}`
                  : method === 'CASH'
                    ? (cashGiven ?? due) >= due
                      ? `Take cash · ${formatINR(due)}`
                      : `Take ${formatINR(cashGiven ?? 0)} cash, split the rest`
                    : (entered ?? due) >= due
                      ? `Paid by ${methodLabel(method)} · ${formatINR(due)}`
                      : `Add ${formatINR(entered ?? 0)}, split the rest`}
          </Button>
        )}
      </div>
      {methods.length === 0 && <Alert>You don’t have permission to take payments.</Alert>}
    </div>
  );
}
