import { ORDER_STATUS_LABELS, type OrderStatus, type PaymentStatus } from '@brewops/shared';
import { Badge } from '@brewops/ui';

const STATUS_TONES: Record<OrderStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'primary'> =
  {
    PENDING_PAYMENT: 'warning',
    PLACED: 'primary',
    ACCEPTED: 'primary',
    PREPARING: 'warning',
    READY: 'success',
    COMPLETED: 'neutral',
    CANCELLED: 'danger',
    REFUNDED: 'danger',
  };

const PAYMENT_LABELS: Record<PaymentStatus, string> = {
  UNPAID: 'Unpaid',
  PARTIALLY_PAID: 'Part paid',
  PAID: 'Paid',
  PARTIALLY_REFUNDED: 'Part refunded',
  REFUNDED: 'Refunded',
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{ORDER_STATUS_LABELS[status]}</Badge>;
}

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  return (
    <Badge tone={status === 'PAID' ? 'success' : status === 'UNPAID' ? 'warning' : 'danger'}>
      {PAYMENT_LABELS[status]}
    </Badge>
  );
}
