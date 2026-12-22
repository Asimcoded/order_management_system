'use client';

import { DOC_TYPE_LABELS, formatINR } from '@brewops/shared';
import { formatBillTime, kotHtml, methodLabel, receiptHtml, type ReceiptData } from './receipt';

/**
 * Printing (TASKS P3-11). Two ways, chosen per register:
 *  - browser: an 80 mm HTML page through the print dialog (works everywhere);
 *  - qz: raw ESC/POS to a thermal printer through QZ Tray (no dialog, opens the cash drawer).
 * Raw mode prints "Rs." because most thermal printers have no ₹ glyph.
 */
export interface PrinterSettings {
  mode: 'browser' | 'qz';
  /** QZ Tray printer name; empty = the computer's default printer */
  printerName: string;
  printKot: boolean;
  /** Kick the cash drawer on cash payments (raw mode only) */
  openDrawer: boolean;
}

const KEY = 'brewops:printer';
const DEFAULTS: PrinterSettings = {
  mode: 'browser',
  printerName: '',
  printKot: false,
  openDrawer: true,
};

export function loadPrinterSettings(): PrinterSettings {
  if (typeof localStorage === 'undefined') return DEFAULTS;
  try {
    return {
      ...DEFAULTS,
      ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PrinterSettings>),
    };
  } catch {
    return DEFAULTS;
  }
}

export function savePrinterSettings(settings: PrinterSettings): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

/** Prints an HTML page in a hidden frame (one print dialog, no new tab). */
export function printHtml(html: string): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const win = frame.contentWindow!;
    win.document.open();
    win.document.write(html);
    win.document.close();
    const done = () => {
      setTimeout(() => frame.remove(), 1000);
      resolve();
    };
    win.addEventListener('afterprint', done, { once: true });
    setTimeout(() => {
      win.focus();
      win.print();
      // Some browsers don't fire afterprint for iframes
      setTimeout(done, 60_000);
    }, 50);
  });
}

// ---------------------------------------------------------------------------
// ESC/POS
// ---------------------------------------------------------------------------

const ESC = '\x1b';
const GS = '\x1d';
const WIDTH = 48; // characters per line, font A on 80 mm paper

const cmd = {
  init: `${ESC}@`,
  left: `${ESC}a\x00`,
  center: `${ESC}a\x01`,
  boldOn: `${ESC}E\x01`,
  boldOff: `${ESC}E\x00`,
  bigOn: `${GS}!\x11`,
  bigOff: `${GS}!\x00`,
  cut: `${GS}V\x41\x03`,
  /** Pulse drawer pin 2 */
  drawer: `${ESC}p\x00\x19\xfa`,
};

/** QR code drawn by the printer itself: model 2, 6 dots per module, error correction M */
const escposQr = (data: string) => {
  const store = data.length + 3;
  return (
    `${GS}(k\x04\x001A2\x00` +
    `${GS}(k\x03\x001C\x06` +
    `${GS}(k\x03\x001E1` +
    `${GS}(k${String.fromCharCode(store % 256, store >> 8)}1P0${data}` +
    `${GS}(k\x03\x001Q0`
  );
};

/** ₹ → Rs., and anything outside plain ASCII dropped (printer code pages vary) */
const ascii = (s: string) =>
  s
    .replace(/₹\s?/g, 'Rs.')
    .replace(/[−–—]/g, '-')
    .replace(/[×]/g, 'x')
    .replace(/[’‘]/g, "'")
    .replace(/[^\x20-\x7e]/g, '');
const money = (paise: number) => ascii(formatINR(paise));
const pair = (left: string, right: string) => {
  const l = ascii(left);
  const r = ascii(right);
  const space = Math.max(1, WIDTH - l.length - r.length);
  return l.length + r.length + 1 > WIDTH
    ? `${l}\n${' '.repeat(Math.max(0, WIDTH - r.length))}${r}\n`
    : `${l}${' '.repeat(space)}${r}\n`;
};
const rule = `${'-'.repeat(WIDTH)}\n`;

export function escposReceipt(r: ReceiptData, options: { drawer: boolean }): string {
  const t = r.totals;
  const tax = r.docType === 'TAX_INVOICE';
  let out = cmd.init + cmd.center + cmd.boldOn + ascii(r.seller.outletName) + '\n' + cmd.boldOff;
  out += ascii(r.seller.legalName) + '\n' + ascii(r.seller.address) + '\n';
  if (r.seller.gstin) out += `GSTIN ${r.seller.gstin}\n`;
  if (r.seller.fssaiNo) out += `FSSAI ${r.seller.fssaiNo}\n`;
  out += rule + cmd.boldOn + DOC_TYPE_LABELS[r.docType] + '\n' + cmd.boldOff;
  if (r.duplicate) out += '*** DUPLICATE ***\n';
  if (r.cancelled) out += '*** CANCELLED ***\n';
  out += cmd.left + pair('Bill no', r.number) + pair('Date', formatBillTime(r.issuedAt));
  if (r.orderNumber !== null)
    out += pair('Order', `#${r.orderNumber}${r.tableName ? ` ${r.tableName}` : ''}`);
  if (r.buyer) out += ascii(`Bill to: ${r.buyer.name}`) + `\nGSTIN ${r.buyer.gstin}\n`;
  out += rule;
  for (const l of r.lines) {
    out += ascii(l.description) + '\n';
    out += pair(
      `  ${l.quantity} x ${money(l.unitPricePaise)}${tax ? ` (${l.taxRateBp / 100}%)` : ''}`,
      money(l.totalPaise),
    );
  }
  out += rule + pair('Subtotal', money(t.subtotalPaise));
  if (t.discountPaise)
    out += pair(
      `Discount${t.discountLabel ? ` (${t.discountLabel})` : ''}`,
      `-${money(t.discountPaise)}`,
    );
  if (t.serviceChargePaise) out += pair('Service charge', money(t.serviceChargePaise));
  if (t.cgstPaise) out += pair('CGST', money(t.cgstPaise));
  if (t.sgstPaise) out += pair('SGST', money(t.sgstPaise));
  if (t.igstPaise) out += pair('IGST', money(t.igstPaise));
  if (t.roundOffPaise) out += pair('Round off', money(t.roundOffPaise));
  out +=
    cmd.boldOn +
    cmd.bigOn +
    pair('TOTAL', money(t.totalPaise)).replace(/ {2,}/, '  ') +
    cmd.bigOff +
    cmd.boldOff;
  if (tax) {
    for (const s of r.taxSummary) {
      out += pair(
        `GST ${s.rateBp / 100}% on ${money(s.taxablePaise)}`,
        `${money(s.cgstPaise)}+${money(s.sgstPaise)}`,
      );
    }
  }
  out += rule;
  for (const p of r.payments) {
    out += pair(`Paid by ${methodLabel(p.method)}`, money(p.amountPaise));
    if (p.changePaise)
      out +=
        pair('  Cash given', money(p.tenderedPaise ?? 0)) + pair('  Change', money(p.changePaise));
  }
  if (r.declaration) out += rule + ascii(r.declaration) + '\n';
  if (r.pickup) {
    out += rule + cmd.center + 'Pickup code\n' + cmd.boldOn + cmd.bigOn + r.pickup.code + '\n';
    out += cmd.bigOff + cmd.boldOff + escposQr(r.pickup.url);
    out += '\nScan to follow your order.\nShow this at the counter.\n';
  }
  out += cmd.center + '\nThank you! Visit again.\n\n\n\n' + cmd.cut;
  if (options.drawer) out += cmd.drawer;
  return out;
}

export function escposKot(ticket: Parameters<typeof kotHtml>[0]): string {
  let out =
    cmd.init +
    cmd.center +
    cmd.boldOn +
    'KITCHEN ORDER\n' +
    cmd.bigOn +
    `#${ticket.number}\n` +
    cmd.bigOff;
  out +=
    ascii(ticket.tableName ?? (ticket.type === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE-IN')) +
    '\n' +
    cmd.boldOff;
  if (ticket.pickupCode && !ticket.tableName) out += `Pickup ${ticket.pickupCode}\n`;
  out += formatBillTime(ticket.createdAt) + '\n' + cmd.left + rule;
  for (const l of ticket.lines) {
    out += cmd.boldOn + ascii(`${l.quantity} x ${l.name}`) + '\n' + cmd.boldOff;
    for (const m of l.modifiers) out += ascii(`   + ${m}`) + '\n';
    if (l.notes) out += ascii(`   >> ${l.notes}`) + '\n';
  }
  if (ticket.notes) out += rule + cmd.boldOn + ascii(ticket.notes) + '\n' + cmd.boldOff;
  return out + '\n\n\n' + cmd.cut;
}

async function printRaw(data: string, printerName: string): Promise<void> {
  const { default: qz } = await import('qz-tray');
  if (!qz.websocket.isActive()) await qz.websocket.connect({ retries: 1, delay: 1 });
  const printer = printerName
    ? await qz.printers.find(printerName)
    : await qz.printers.getDefault();
  const config = qz.configs.create(Array.isArray(printer) ? printer[0]! : printer, {
    encoding: 'ISO-8859-1',
  });
  await qz.print(config, [{ type: 'raw', format: 'command', flavor: 'plain', data }]);
}

/** Prints a bill the way this register is set up; falls back to the browser if QZ Tray fails. */
export async function printReceipt(
  receipt: ReceiptData,
  options: { cash?: boolean } = {},
): Promise<void> {
  const settings = loadPrinterSettings();
  if (settings.mode === 'qz') {
    try {
      await printRaw(
        escposReceipt(receipt, { drawer: !!options.cash && settings.openDrawer }),
        settings.printerName,
      );
      return;
    } catch (error) {
      console.warn('QZ Tray printing failed; using the browser instead', error);
    }
  }
  await printHtml(receiptHtml(receipt));
}

export async function printKot(ticket: Parameters<typeof kotHtml>[0]): Promise<void> {
  const settings = loadPrinterSettings();
  if (settings.mode === 'qz') {
    try {
      await printRaw(escposKot(ticket), settings.printerName);
      return;
    } catch (error) {
      console.warn('QZ Tray printing failed; using the browser instead', error);
    }
  }
  await printHtml(kotHtml(ticket));
}
