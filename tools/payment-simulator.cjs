/**
 * A stand-in for Razorpay on your own computer: the same API paths, a payment window for the
 * website, UPI QR codes, payment links, refunds and signed webhooks. No real money, no account.
 *
 *   pnpm payments:simulate        then open http://localhost:4010
 *
 * Used by the integration and end-to-end tests too. The API refuses to use it in production.
 */
const { createHmac, randomBytes } = require('node:crypto');
const { createServer } = require('node:http');

const id = (prefix) => `${prefix}_${randomBytes(7).toString('hex')}`;
const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rupees = (paise) => `₹${(paise / 100).toFixed(2)}`;

function createPaymentSimulator({
  apiUrl = null,
  webhookSecret = 'simulator-webhook-secret',
} = {}) {
  /** Orders, QR codes and links by id */
  const requests = new Map();
  const payments = new Map();
  const refunds = new Map();
  const state = {
    /** Every API call: { method, path, keyId, body, headers } */
    calls: [],
    /** The next refunds answer with an error this many times */
    failRefunds: 0,
    /** true = answer nothing useful, like an outage */
    down: false,
  };
  let base = '';

  /** Marks a request as paid. `amount`/`status` can be changed to try out trouble. */
  function pay(requestId, { amount, status = 'captured' } = {}) {
    const request = requests.get(requestId);
    if (!request) throw new Error(`Unknown payment request ${requestId}`);
    const payment = {
      id: id('pay'),
      entity: 'payment',
      amount: amount ?? request.amount,
      currency: 'INR',
      status,
      captured: status === 'captured',
      order_id: request.kind === 'order' ? request.id : null,
      method: 'upi',
      email: 'payer@example.test',
      contact: '+919800000000',
      vpa: 'payer@upi',
      notes: request.notes,
      created_at: now(),
    };
    payments.set(payment.id, payment);
    request.payments.push(payment.id);
    if (status === 'captured') request.status = 'paid';
    return payment;
  }

  /** The webhook Razorpay would send for a payment or refund */
  function webhook(event, entities, secret = webhookSecret, eventId = id('evt')) {
    const body = JSON.stringify({
      entity: 'event',
      account_id: 'acc_simulator',
      event,
      contains: Object.keys(entities),
      payload: Object.fromEntries(Object.entries(entities).map(([k, entity]) => [k, { entity }])),
      created_at: now(),
    });
    return {
      body,
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': hmac(secret, body),
        'x-razorpay-event-id': eventId,
      },
    };
  }

  function paidWebhook(payment, secret, eventId) {
    const request = [...requests.values()].find((r) => r.payments.includes(payment.id));
    if (request.kind === 'qr')
      return webhook('qr_code.credited', { payment, qr_code: { id: request.id } }, secret, eventId);
    if (request.kind === 'link')
      return webhook(
        'payment_link.paid',
        { payment, payment_link: { id: request.id, status: 'paid' } },
        secret,
        eventId,
      );
    return webhook('payment.captured', { payment }, secret, eventId);
  }

  async function deliver(tenantId, hook) {
    if (!apiUrl || !tenantId) return;
    await fetch(`${apiUrl}/api/v1/webhooks/razorpay/${tenantId}`, {
      method: 'POST',
      headers: hook.headers,
      body: hook.body,
    }).catch((error) => console.error(`Webhook not delivered: ${error.message}`));
  }

  function api(method, path, body, auth, headers) {
    const [keyId, keySecret] = Buffer.from((auth ?? '').replace('Basic ', ''), 'base64')
      .toString()
      .split(':');
    state.calls.push({ method, path, keyId, body, headers });
    if (state.down) return [503, { error: { description: 'Simulated outage' } }];
    if (!keyId || !keySecret || keySecret.startsWith('wrong')) {
      return [401, { error: { description: 'Authentication failed' } }];
    }
    const make = (kind, prefix, amount, extra) => {
      const request = {
        id: id(prefix),
        kind,
        amount,
        notes: body.notes ?? {},
        description: body.description ?? body.receipt ?? '',
        status: 'open',
        payments: [],
        keySecret,
        createdAt: Date.now(),
      };
      requests.set(request.id, request);
      return { id: request.id, amount, notes: request.notes, ...extra(request) };
    };
    const found = (entity) =>
      entity ? [200, entity] : [404, { error: { description: 'Not found' } }];
    const paymentsOf = (requestId) => {
      const items = (requests.get(requestId)?.payments ?? []).map((p) => payments.get(p));
      return [200, { entity: 'collection', count: items.length, items }];
    };
    let m;
    if (method === 'GET' && path === '/payments')
      return [200, { entity: 'collection', count: 0, items: [] }];
    if (method === 'POST' && path === '/orders')
      return [
        200,
        make('order', 'order', body.amount, () => ({ entity: 'order', status: 'created' })),
      ];
    if (method === 'POST' && path === '/payments/qr_codes')
      return [
        200,
        make('qr', 'qr', body.payment_amount, (r) => ({
          entity: 'qr_code',
          status: 'active',
          image_url: `${base}/qr/${r.id}.svg`,
        })),
      ];
    if (method === 'POST' && path === '/payment_links')
      return [
        200,
        make('link', 'plink', body.amount, (r) => ({
          status: 'created',
          short_url: `${base}/?pay=${r.id}`,
        })),
      ];
    if ((m = /^\/orders\/([^/]+)\/payments$/.exec(path))) return paymentsOf(m[1]);
    if ((m = /^\/payments\/qr_codes\/([^/]+)\/payments$/.exec(path))) return paymentsOf(m[1]);
    if (
      (m = /^\/payments\/qr_codes\/([^/]+)\/close$/.exec(path)) ||
      (m = /^\/payment_links\/([^/]+)\/cancel$/.exec(path))
    ) {
      const request = requests.get(m[1]);
      if (request?.status === 'paid')
        return [400, { error: { description: 'Already paid or closed' } }];
      if (request) request.status = 'closed';
      return found(request && { id: request.id, status: 'closed' });
    }
    if ((m = /^\/payment_links\/([^/]+)$/.exec(path))) {
      const request = requests.get(m[1]);
      return found(
        request && {
          id: request.id,
          status: request.status === 'paid' ? 'paid' : 'created',
          payments: request.payments.length
            ? request.payments.map((p) => ({ payment_id: p, status: 'captured' }))
            : null,
        },
      );
    }
    if (method === 'POST' && (m = /^\/payments\/([^/]+)\/capture$/.exec(path))) {
      const payment = payments.get(m[1]);
      if (payment) Object.assign(payment, { status: 'captured', captured: true });
      return found(payment);
    }
    if (method === 'POST' && (m = /^\/payments\/([^/]+)\/refund$/.exec(path))) {
      if (state.failRefunds > 0) {
        state.failRefunds--;
        return [400, { error: { description: 'Your account does not have enough balance' } }];
      }
      const payment = payments.get(m[1]);
      if (!payment) return found(null);
      const key = headers['x-refund-idempotency'];
      const same = [...refunds.values()].find((r) => key && r.key === key);
      if (same) return [200, same];
      const before = [...refunds.values()]
        .filter((r) => r.payment_id === payment.id)
        .reduce((sum, r) => sum + r.amount, 0);
      if (before + body.amount > payment.amount)
        return [400, { error: { description: 'The refund is more than was paid' } }];
      const refund = {
        id: id('rfnd'),
        entity: 'refund',
        payment_id: payment.id,
        amount: body.amount,
        status: 'processed',
        key,
      };
      refunds.set(refund.id, refund);
      return [200, refund];
    }
    if ((m = /^\/refunds\/([^/]+)$/.exec(path))) return found(refunds.get(m[1]));
    if ((m = /^\/payments\/([^/]+)$/.exec(path))) return found(payments.get(m[1]));
    return [404, { error: { description: `Not simulated: ${method} ${path}` } }];
  }

  function page() {
    const rows = [...requests.values()]
      .reverse()
      .slice(0, 50)
      .map(
        (r) => `<tr><td>${escape(r.description)}</td><td>${r.kind}</td><td>${rupees(r.amount)}</td>
          <td>${r.status}</td><td>${
            r.status === 'open' ? `<button data-id="${r.id}">Pay ${rupees(r.amount)}</button>` : ''
          }</td></tr>`,
      )
      .join('');
    return `<!doctype html><meta charset="utf-8"><title>Payment simulator</title>
      <style>body{font:16px system-ui;max-width:48rem;margin:2rem auto;padding:0 1rem}
      td,th{padding:.5rem;text-align:left}button{padding:.5rem 1rem}</style>
      <h1>Payment simulator</h1><p>Plays the customer's bank app. No real money.</p>
      <table><tr><th>What</th><th>How</th><th>Amount</th><th>Status</th><th></th></tr>${rows}</table>
      <p><a href="/">Refresh</a></p>
      <script>document.onclick=async(e)=>{const id=e.target.dataset?.id;if(!id)return;
      await fetch('/sim/pay',{method:'POST',body:JSON.stringify({id})});location.href='/'}</script>`;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'content-type': `${type}; charset=utf-8`,
        'access-control-allow-origin': '*',
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (url.pathname.startsWith('/v1/')) {
        const [status, body] = api(
          req.method,
          url.pathname.slice(3),
          raw ? JSON.parse(raw) : {},
          req.headers.authorization,
          req.headers,
        );
        return send(status, body);
      }
      if (url.pathname === '/checkout.js') {
        return send(200, `(${checkoutScript})(${JSON.stringify(base)});`, 'text/javascript');
      }
      if (url.pathname === '/sim/pay' && req.method === 'POST') {
        const request = requests.get(JSON.parse(raw).id);
        if (!request || request.status !== 'open') return send(409, { error: 'Not open' });
        const payment = pay(request.id);
        await deliver(request.notes.tenant_id, paidWebhook(payment));
        return send(200, {
          razorpay_order_id: request.id,
          razorpay_payment_id: payment.id,
          razorpay_signature: hmac(request.keySecret, `${request.id}|${payment.id}`),
        });
      }
      if (url.pathname.startsWith('/qr/')) {
        const request = requests.get(url.pathname.slice(4, -4));
        const label = request ? rupees(request.amount) : 'Unknown';
        return send(
          200,
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" fill="#fff"/><rect x="20" y="20" width="200" height="200" fill="none" stroke="#111" stroke-width="8" stroke-dasharray="16 8"/><text x="120" y="105" text-anchor="middle" font-family="sans-serif" font-size="18">Simulated UPI QR</text><text x="120" y="140" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="700">${label}</text></svg>`,
          'image/svg+xml',
        );
      }
      if (url.pathname === '/') return send(200, page(), 'text/html');
      return send(404, { error: 'Not found' });
    } catch (error) {
      return send(500, { error: { description: String(error) } });
    }
  });

  return {
    state,
    requests,
    payments,
    refunds,
    pay,
    webhook,
    paidWebhook,
    webhookSecret,
    signature: hmac,
    listen: (port = 0) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          base = `http://localhost:${server.address().port}`;
          resolve(base);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Runs in the browser: the same `new Razorpay(options).open()` as the real checkout.js */
function checkoutScript(base) {
  window.Razorpay = class {
    constructor(options) {
      this.options = options;
    }
    on() {}
    open() {
      const { options } = this;
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-label', 'Simulated payment');
      dialog.style.cssText = 'margin:auto;padding:24px;border-radius:16px;max-width:320px;border:0';
      const title = document.createElement('p');
      title.textContent = `${options.name}: ₹${(options.amount / 100).toFixed(2)}`;
      const button = (label, onclick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText = 'display:block;width:100%;padding:12px;margin-top:12px';
        b.onclick = onclick;
        return b;
      };
      const close = () => {
        dialog.close();
        dialog.remove();
      };
      dialog.append(
        title,
        button('Pay (simulated)', async () => {
          const res = await fetch(`${base}/sim/pay`, {
            method: 'POST',
            body: JSON.stringify({ id: options.order_id }),
          });
          const body = await res.json();
          close();
          if (res.ok) options.handler(body);
          else options.modal?.ondismiss?.();
        }),
        button('Cancel', () => {
          close();
          options.modal?.ondismiss?.();
        }),
      );
      document.body.append(dialog);
      dialog.showModal();
    }
  };
}

module.exports = { createPaymentSimulator };

if (require.main === module) {
  const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
  const port = Number(process.env.PAYMENT_SIMULATOR_PORT ?? 4010);
  createPaymentSimulator({ apiUrl })
    .listen(port)
    .then((base) => {
      console.warn(`Payment simulator on ${base} (webhooks go to ${apiUrl})`);
    });
}
