/** What the app needs from a payment gateway; Razorpay is the first one (TASKS P5-03). */
export interface GatewayPayment {
  id: string;
  amountPaise: number;
  currency: string;
  /** authorized = the bank said yes, but the money is only ours once captured */
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
}

export type GatewayRefundState = 'pending' | 'processed' | 'failed';

export interface PaymentRequestInfo {
  amountPaise: number;
  /** Our payment intent's reference, at most 40 characters */
  receipt: string;
  description: string;
  notes: Record<string, string>;
  expiresAt: Date;
}

export interface PaymentProvider {
  /** Throws GatewayError (401) when the keys are wrong */
  verifyKeys(): Promise<void>;
  createOrder(input: PaymentRequestInfo): Promise<{ id: string }>;
  createQr(input: PaymentRequestInfo): Promise<{ id: string; imageUrl: string }>;
  createLink(input: PaymentRequestInfo & { phone: string }): Promise<{ id: string; url: string }>;
  /** Stops a QR or link from being paid */
  close(kind: 'QR' | 'LINK', id: string): Promise<void>;
  /** Payments made against an order, QR or link */
  paymentsOf(kind: 'CHECKOUT' | 'QR' | 'LINK', id: string): Promise<GatewayPayment[]>;
  payment(id: string): Promise<GatewayPayment>;
  capture(payment: GatewayPayment): Promise<GatewayPayment>;
  /** Safe to repeat with the same key */
  refund(input: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
  }): Promise<{ id: string; status: GatewayRefundState }>;
  refundStatus(id: string): Promise<GatewayRefundState>;
  /** Signature the browser brings back from the payment window */
  checkoutSignatureValid(orderId: string, paymentId: string, signature: string): boolean;
}

export class GatewayError extends Error {
  override name = 'GatewayError';
  constructor(
    message: string,
    /** HTTP status, or 0 when the gateway didn't answer */
    readonly status: number,
  ) {
    super(message);
  }
  /** Asking again later may work */
  get temporary(): boolean {
    return this.status === 0 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
}
