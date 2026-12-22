import { UNIT_LABELS, formatINR, type PurchaseOrderDto } from '@brewops/shared';
import { esc, formatBillTime } from './receipt';

/** The order as a WhatsApp message to the supplier */
export function whatsappUrl(po: PurchaseOrderDto, cafe: string): string | null {
  if (!po.supplier.phone) return null;
  const text = [
    `Purchase order ${po.number} from ${cafe}`,
    ...po.lines.map((l) => `- ${l.name}: ${l.quantity} ${UNIT_LABELS[l.unit]}`),
    `Deliver to: ${po.outletName}, ${po.outletAddress}`,
    ...(po.notes ? [po.notes] : []),
  ].join('\n');
  return `https://wa.me/${po.supplier.phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}

/** An A4 page to print or save as PDF */
export function purchaseOrderHtml(po: PurchaseOrderDto, cafe: string): string {
  const rows = po.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.name)}</td><td class="n">${l.quantity} ${UNIT_LABELS[l.unit]}</td>` +
        `<td class="n">${formatINR(l.pricePaise)} / ${UNIT_LABELS[l.unit]}</td><td class="n">${formatINR(l.totalPaise)}</td></tr>`,
    )
    .join('');
  const s = po.supplier;
  return `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><title>${esc(po.number)}</title><style>
    @page { size: A4; margin: 18mm } body { font: 11pt system-ui, sans-serif; color: #000 }
    h1 { font-size: 18pt; margin: 0 0 4pt } table { width: 100%; border-collapse: collapse; margin-top: 16pt }
    th, td { text-align: left; padding: 6pt; border-bottom: 1px solid #bbb } .n { text-align: right }
    .two { display: flex; gap: 24pt; margin-top: 12pt } .two > div { flex: 1 } small { color: #444 }
  </style></head><body>
    <h1>Purchase order ${esc(po.number)}</h1><small>${esc(formatBillTime(po.createdAt))}</small>
    <div class="two"><div><small>To</small><br><b>${esc(s.name)}</b><br>${[
      s.phone,
      s.email,
      s.gstin && `GSTIN ${s.gstin}`,
    ]
      .filter((v): v is string => !!v)
      .map(esc)
      .join('<br>')}</div>
    <div><small>Deliver to</small><br><b>${esc(cafe)}, ${esc(po.outletName)}</b><br>${esc(po.outletAddress)}</div></div>
    <table><thead><tr><th>Item</th><th class="n">Quantity</th><th class="n">Price</th><th class="n">Amount</th></tr></thead>
    <tbody>${rows}<tr><td colspan="3" class="n"><b>Total</b></td><td class="n"><b>${formatINR(po.totalPaise)}</b></td></tr></tbody></table>
    ${po.notes ? `<p>${esc(po.notes)}</p>` : ''}</body></html>`;
}
