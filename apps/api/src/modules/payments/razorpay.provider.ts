import { createHmac } from 'node:crypto';
import { safeEqual } from '../../common/security/crypto';
import {
  GatewayError,
  type GatewayPayment,
  type GatewayRefundState,
  type PaymentProvider,
  type PaymentRequestInfo,
} from './payment-provider';

const TIMEOUT_MS = 10_000;

interface RazorpayPayment {
  id: string;
  amount: number;
  currency: string;
  status: GatewayPayment['status'];
}

const toPayment = (p: RazorpayPayment): GatewayPayment => ({
  id: p.id,
  amountPaise: p.amount,
  currency: p.currency,
  status: p.status,
});
const unix = (date: Date) => Math.floor(date.getTime() / 1000);
const REFUND_STATES: Record<string, GatewayRefundState> = {
  processed: 'processed',
  failed: 'failed',
};

/** Hex HMAC-SHA256, used by Razorpay for webhooks and checkout */
export const razorpaySignature = (secret: string, body: string | Buffer) =>
  createHmac('sha256', secret).update(body).digest('hex');

/** Razorpay REST API (https://razorpay.com/docs/api), with one café's own keys. */
export class RazorpayProvider implements PaymentProvider {
  constructor(
    private readonly baseUrl: string,
    private readonly keyId: string,
    private readonly keySecret: string,
  ) {}

  async verifyKeys(): Promise<void> {
    await this.call('GET', '/payments?count=1');
  }

  createOrder(input: PaymentRequestInfo): Promise<{ id: string }> {
    return this.call('POST', '/orders', {
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      notes: input.notes,
      payment: {
        capture: 'automatic',
        capture_options: {
          automatic_expiry_period: 30,
          manual_expiry_period: 7200,
          refund_speed: 'normal',
        },
      },
    });
  }

  async createQr(input: PaymentRequestInfo): Promise<{ id: string; imageUrl: string }> {
    const qr = await this.call<{ id: string; image_url: string }>('POST', '/payments/qr_codes', {
      type: 'upi_qr',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: input.amountPaise,
      description: input.description,
      close_by: unix(input.expiresAt),
      notes: input.notes,
    });
    return { id: qr.id, imageUrl: qr.image_url };
  }

  async createLink(
    input: PaymentRequestInfo & { phone: string },
  ): Promise<{ id: string; url: string }> {
    const link = await this.call<{ id: string; short_url: string }>('POST', '/payment_links', {
      amount: input.amountPaise,
      currency: 'INR',
      accept_partial: false,
      description: input.description,
      reference_id: input.receipt,
      customer: { contact: input.phone },
      notify: { sms: true, email: false },
      reminder_enable: false,
      expire_by: unix(input.expiresAt),
      notes: input.notes,
    });
    return { id: link.id, url: link.short_url };
  }

  async close(kind: 'QR' | 'LINK', id: string): Promise<void> {
    await this.call(
      'POST',
      kind === 'QR' ? `/payments/qr_codes/${enc(id)}/close` : `/payment_links/${enc(id)}/cancel`,
    );
  }

  async paymentsOf(kind: 'CHECKOUT' | 'QR' | 'LINK', id: string): Promise<GatewayPayment[]> {
    if (kind === 'LINK') {
      const link = await this.call<{ payments: { payment_id: string }[] | null }>(
        'GET',
        `/payment_links/${enc(id)}`,
      );
      return Promise.all((link.payments ?? []).map((p) => this.payment(p.payment_id)));
    }
    const path = kind === 'QR' ? `/payments/qr_codes/${enc(id)}` : `/orders/${enc(id)}`;
    const list = await this.call<{ items: RazorpayPayment[] }>('GET', `${path}/payments`);
    return list.items.map(toPayment);
  }

  async payment(id: string): Promise<GatewayPayment> {
    return toPayment(await this.call<RazorpayPayment>('GET', `/payments/${enc(id)}`));
  }

  async capture(payment: GatewayPayment): Promise<GatewayPayment> {
    return toPayment(
      await this.call<RazorpayPayment>('POST', `/payments/${enc(payment.id)}/capture`, {
        amount: payment.amountPaise,
        currency: payment.currency,
      }),
    );
  }

  async refund(input: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
  }): Promise<{ id: string; status: GatewayRefundState }> {
    const refund = await this.call<{ id: string; status: string }>(
      'POST',
      `/payments/${enc(input.paymentId)}/refund`,
      { amount: input.amountPaise, speed: 'normal', notes: { refund_id: input.idempotencyKey } },
      { 'X-Refund-Idempotency': input.idempotencyKey },
    );
    return { id: refund.id, status: REFUND_STATES[refund.status] ?? 'pending' };
  }

  async refundStatus(id: string): Promise<GatewayRefundState> {
    const refund = await this.call<{ status: string }>('GET', `/refunds/${enc(id)}`);
    return REFUND_STATES[refund.status] ?? 'pending';
  }

  checkoutSignatureValid(orderId: string, paymentId: string, signature: string): boolean {
    return safeEqual(razorpaySignature(this.keySecret, `${orderId}|${paymentId}`), signature);
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<T> {
    let res: Response;
    let data: unknown;
    try {
      res = await fetch(`${this.baseUrl}/v1${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      data = await res.json().catch(() => null);
    } catch {
      throw new GatewayError('Razorpay didn’t answer', 0);
    }
    if (!res.ok) {
      const description = (data as { error?: { description?: string } } | null)?.error?.description;
      throw new GatewayError(description ?? `Razorpay error ${res.status}`, res.status);
    }
    return data as T;
  }
}

const enc = encodeURIComponent;
