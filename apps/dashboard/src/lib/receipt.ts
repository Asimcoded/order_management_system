import {
  DOC_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  formatINR,
  type DocType,
  type InvoiceDto,
  type OrderDto,
  type OrderTicketDto,
  type TaxRateSummary,
} from '@brewops/shared';
import { qrSvg } from '@brewops/ui/qr';

/**
 * What a printed bill shows (TASKS P3-11). Made from an issued invoice, or on the POS from a
 * bill made while offline, so both print exactly the same way.
 */
export interface ReceiptData {
  docType: DocType;
  seller: InvoiceDto['seller'];
  number: string;
  issuedAt: string;
  orderNumber: number | null;
  orderType: string | null;
  tableName: string | null;
  buyer: { name: string; gstin: string } | null;
  placeOfSupply: string;
  lines: {
    description: string;
    quantity: number;
    unitPricePaise: number;
    totalPaise: number;
    taxRateBp: number;
  }[];
  totals: {
    subtotalPaise: number;
    discountPaise: number;
    discountLabel: string | null;
    serviceChargePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    roundOffPaise: number;
    totalPaise: number;
  };
  taxSummary: TaxRateSummary[];
  payments: {
    method: string;
    amountPaise: number;
    tenderedPaise: number | null;
    changePaise: number | null;
  }[];
  declaration: string | null;
  /** Code and QR the customer shows at the counter; not on bills made offline or for a table */
  pickup?: { code: string; url: string } | null;
  /** Reprints say DUPLICATE (TC-INV-10) */
  duplicate: boolean;
  cancelled: boolean;
  offline: boolean;
}

/** The pickup code to print, while the order still has to be collected at the counter. */
export function pickupOf(order: OrderDto): ReceiptData['pickup'] {
  const open = !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(order.status);
  if (!open || order.tableName || !order.pickupCode || !order.trackUrl) return null;
  return { code: order.pickupCode, url: order.trackUrl };
}

export function receiptFromInvoice(
  invoice: InvoiceDto,
  extra: {
    orderType?: string | null;
    tableName?: string | null;
    duplicate?: boolean;
    pickup?: ReceiptData['pickup'];
  } = {},
): ReceiptData {
  return {
    docType: invoice.docType,
    seller: invoice.seller,
    number: invoice.number,
    issuedAt: invoice.issuedAt,
    orderNumber: invoice.orderNumber,
    orderType: extra.orderType ?? null,
    tableName: extra.tableName ?? null,
    buyer: invoice.buyer,
    placeOfSupply: invoice.placeOfSupply,
    lines: invoice.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPricePaise: l.unitPricePaise,
      totalPaise: l.unitPricePaise * l.quantity,
      taxRateBp: l.taxRateBp,
    })),
    totals: invoice.totals,
    taxSummary: invoice.taxSummary,
    payments: invoice.payments,
    declaration: invoice.declaration,
    pickup: extra.pickup ?? null,
    duplicate: extra.duplicate ?? invoice.printCount > 1,
    cancelled: invoice.status === 'CANCELLED',
    offline: invoice.offline,
  };
}

const METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  CARD: 'Card',
  ONLINE: 'Online',
};
export const methodLabel = (method: string) => METHOD_LABELS[method] ?? method;

const rate = (bp: number) => `${bp / 100}%`;
/** Escapes text put into printed HTML (names and notes are typed by staff and customers) */
export const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function formatBillTime(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

const PAGE_CSS = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 4mm 4mm 8mm; width: 80mm; font: 12px/1.35 ui-monospace, Menlo, Consolas, monospace; color: #000; }
  h1 { font-size: 15px; margin: 0; text-align: center; }
  .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; } .s { font-size: 11px; }
  .big { font-size: 22px; font-weight: 700; text-align: center; margin: 2mm 0; }
  .code { font-size: 34px; font-weight: 700; letter-spacing: 4px; text-align: center; }
  .qr { width: 36mm; margin: 0 auto; }
  hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0; }
  table { width: 100%; border-collapse: collapse; } td { vertical-align: top; padding: 0.5mm 0; }
  .tag { border: 1px solid #000; padding: 1mm; text-align: center; font-weight: 700; margin: 2mm 0; }
`;

/** 80 mm receipt as HTML (printed through the browser's print dialog) */
export function receiptHtml(r: ReceiptData): string {
  const row = (label: string, value: string, cls = '') =>
    `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${esc(value)}</td></tr>`;
  const t = r.totals;
  const tax = r.docType === 'TAX_INVOICE';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.number)}</title><style>${PAGE_CSS}</style></head><body>
  <h1>${esc(r.seller.outletName)}</h1>
  <div class="c s">${esc(r.seller.legalName)}<br>${esc(r.seller.address)}${r.seller.phone ? `<br>Ph ${esc(r.seller.phone)}` : ''}
  ${r.seller.gstin ? `<br>GSTIN ${esc(r.seller.gstin)}` : ''}${r.seller.fssaiNo ? `<br>FSSAI ${esc(r.seller.fssaiNo)}` : ''}</div>
  <hr><div class="c b">${esc(DOC_TYPE_LABELS[r.docType])}</div>
  ${r.duplicate ? '<div class="tag">DUPLICATE</div>' : ''}
  ${r.cancelled ? '<div class="tag">CANCELLED</div>' : ''}
  <table class="s">
    ${row('Bill no', r.number)}
    ${row('Date', formatBillTime(r.issuedAt))}
    ${r.orderNumber !== null ? row('Order', `#${r.orderNumber}${r.tableName ? ` · ${r.tableName}` : r.orderType === 'TAKEAWAY' ? ' · Takeaway' : ''}`) : ''}
    ${tax ? row('Place of supply', r.placeOfSupply) : ''}
  </table>
  ${r.buyer ? `<div class="s">Bill to: ${esc(r.buyer.name)}<br>GSTIN ${esc(r.buyer.gstin)}</div>` : ''}
  <hr><table>
    ${r.lines
      .map(
        (l) =>
          `<tr><td colspan="2">${esc(l.description)}</td></tr>` +
          row(
            `  ${l.quantity} × ${formatINR(l.unitPricePaise)}${tax ? ` (${rate(l.taxRateBp)})` : ''}`,
            formatINR(l.totalPaise),
            's',
          ),
      )
      .join('')}
  </table><hr><table>
    ${row('Subtotal', formatINR(t.subtotalPaise))}
    ${t.discountPaise ? row(`Discount${t.discountLabel ? ` (${t.discountLabel})` : ''}`, `−${formatINR(t.discountPaise)}`) : ''}
    ${t.serviceChargePaise ? row('Service charge', formatINR(t.serviceChargePaise)) : ''}
    ${t.cgstPaise ? row('CGST', formatINR(t.cgstPaise)) : ''}
    ${t.sgstPaise ? row('SGST', formatINR(t.sgstPaise)) : ''}
    ${t.igstPaise ? row('IGST', formatINR(t.igstPaise)) : ''}
    ${t.roundOffPaise ? row('Round off', formatINR(t.roundOffPaise)) : ''}
  </table>
  <div class="big">${formatINR(t.totalPaise)}</div>
  ${
    tax && r.taxSummary.length
      ? `<table class="s"><tr class="b"><td>GST</td><td class="r">Taxable</td><td class="r">CGST</td><td class="r">SGST</td></tr>${r.taxSummary
          .map(
            (s) =>
              `<tr><td>${rate(s.rateBp)}</td><td class="r">${formatINR(s.taxablePaise)}</td><td class="r">${formatINR(s.cgstPaise)}</td><td class="r">${formatINR(s.sgstPaise)}</td></tr>`,
          )
          .join('')}</table><hr>`
      : ''
  }
  <table class="s">${r.payments
    .map(
      (p) =>
        row(`Paid by ${methodLabel(p.method)}`, formatINR(p.amountPaise)) +
        (p.changePaise
          ? row('  Cash given', formatINR(p.tenderedPaise ?? 0)) +
            row('  Change', formatINR(p.changePaise))
          : ''),
    )
    .join('')}</table>
  ${r.declaration ? `<hr><div class="c s">${esc(r.declaration)}</div>` : ''}
  ${
    r.pickup
      ? `<hr><div class="c">Pickup code</div><div class="code">${esc(r.pickup.code)}</div>
  <div class="qr">${qrSvg(r.pickup.url)}</div><div class="c s">Scan to follow your order. Show this at the counter.</div>`
      : ''
  }
  <hr><div class="c s">Thank you! Visit again.</div>
  </body></html>`;
}

/** Kitchen order ticket: no prices, big order number, notes stand out (TASKS P3-11) */
export function kotHtml(
  ticket: Pick<
    OrderTicketDto,
    | 'number'
    | 'type'
    | 'tableName'
    | 'customerName'
    | 'notes'
    | 'lines'
    | 'createdAt'
    | 'pickupCode'
  >,
): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>KOT #${ticket.number}</title><style>${PAGE_CSS}
    .item { font-size: 15px; font-weight: 700; } .note { border-left: 3px solid #000; padding-left: 2mm; }</style></head><body>
    <div class="c b">KITCHEN ORDER</div>
    <div class="big">#${ticket.number}</div>
    <div class="c">${ticket.tableName ? esc(ticket.tableName) : ticket.type === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE-IN'}${ticket.customerName ? ` · ${esc(ticket.customerName)}` : ''}</div>
    ${ticket.pickupCode && !ticket.tableName ? `<div class="c b">Pickup ${esc(ticket.pickupCode)}</div>` : ''}
    <div class="c s">${formatBillTime(ticket.createdAt)}</div><hr>
    ${ticket.lines
      .map(
        (l) =>
          `<div class="item">${l.quantity} × ${esc(l.name)}</div>` +
          l.modifiers.map((m) => `<div>&nbsp;&nbsp;+ ${esc(m)}</div>`).join('') +
          (l.notes ? `<div class="note">${esc(l.notes)}</div>` : ''),
      )
      .join('')}
    ${ticket.notes ? `<hr><div class="note b">${esc(ticket.notes)}</div>` : ''}
    </body></html>`;
}

export { ORDER_STATUS_LABELS };
