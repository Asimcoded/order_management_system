export interface SimulatedPayment {
  id: string;
  amount: number;
  status: string;
  order_id: string | null;
}
export interface SimulatedWebhook {
  body: string;
  headers: Record<string, string>;
}
export interface SimulatedRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}
export interface PaymentSimulator {
  state: {
    calls: {
      method: string;
      path: string;
      keyId: string;
      body: Record<string, unknown>;
      headers: Record<string, string>;
    }[];
    failRefunds: number;
    down: boolean;
  };
  requests: Map<string, { id: string; kind: string; amount: number; status: string }>;
  payments: Map<string, SimulatedPayment>;
  refunds: Map<string, SimulatedRefund>;
  pay(requestId: string, change?: { amount?: number; status?: string }): SimulatedPayment;
  webhook(
    event: string,
    entities: Record<string, object>,
    secret?: string,
    eventId?: string,
  ): SimulatedWebhook;
  paidWebhook(payment: SimulatedPayment, secret?: string, eventId?: string): SimulatedWebhook;
  webhookSecret: string;
  signature(secret: string, text: string): string;
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}
export function createPaymentSimulator(options?: {
  apiUrl?: string | null;
  webhookSecret?: string;
}): PaymentSimulator;
