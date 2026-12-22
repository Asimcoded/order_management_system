import type { CheckoutDto } from '@brewops/shared';
import { api } from './api';

interface GatewayResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
interface GatewayWindow {
  Razorpay?: new (options: object) => { open(): void };
}

let loading: Promise<void> | null = null;

/** The gateway's own script; only loaded when somebody pays. */
function loadGateway(src: string): Promise<void> {
  if ((window as GatewayWindow).Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('The payment window didn’t load. Check your connection and try again.'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Opens the payment window. True once paid, false if the customer closed it. Card and UPI details
 * go to the gateway only, never through our pages or servers.
 */
export async function payOnline(token: string, checkout: CheckoutDto): Promise<boolean> {
  await loadGateway(checkout.scriptUrl);
  const { Razorpay } = window as GatewayWindow;
  if (!Razorpay) throw new Error('The payment window didn’t load. Please try again.');
  const result = await new Promise<GatewayResult | null>((resolve) => {
    new Razorpay({
      key: checkout.keyId,
      order_id: checkout.gatewayOrderId,
      amount: checkout.amountPaise,
      currency: 'INR',
      name: checkout.cafeName,
      prefill: {
        name: checkout.customerName ?? undefined,
        contact: checkout.customerPhone ?? undefined,
      },
      theme: { color: '#5b3a24' },
      handler: resolve,
      modal: { ondismiss: () => resolve(null) },
    }).open();
  });
  if (!result) return false;
  try {
    await api(`/orders/${token}/verify`, {
      body: {
        gatewayOrderId: result.razorpay_order_id,
        gatewayPaymentId: result.razorpay_payment_id,
        signature: result.razorpay_signature,
      },
    });
  } catch {
    // The money is paid; the gateway tells our server too, so the tracker will catch up
  }
  return true;
}
