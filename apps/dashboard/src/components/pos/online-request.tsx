'use client';

import { formatINR, type OrderDto, type PaymentRequestDto } from '@brewops/shared';
import { Alert, Button } from '@brewops/ui';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@/components/dialog';
import { errorMessage, post } from '@/lib/api';

export interface OnlineAsk {
  kind: 'QR' | 'LINK';
  phone: string | null;
}

const CHECK_MS = 5_000;

/** Waits for the customer to pay a UPI QR or a payment link (TASKS P5-08, TC-PAY-11). */
export function OnlineRequestDialog({
  order,
  ask,
  onPaid,
  onOtherWay,
  onClose,
}: {
  order: OrderDto;
  ask: OnlineAsk;
  onPaid: (order: OrderDto) => void;
  /** The customer pays by cash or card machine after all */
  onOtherWay: () => void;
  onClose: () => void;
}) {
  const [request, setRequest] = useState<PaymentRequestDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const paid = useRef(onPaid);
  useEffect(() => {
    paid.current = onPaid;
  });

  const { id } = order;
  const { kind, phone } = ask;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    // Asks the gateway itself, so it also works when its webhook can't reach us
    const check = async () => {
      try {
        const now = await post<OrderDto>(`/orders/${id}/payment-check`);
        if (!live) return;
        if (now.balancePaise === 0) return paid.current(now);
        if (now.status === 'CANCELLED')
          return setError('Not paid in time: the order was cancelled.');
      } catch {
        // Try again
      }
      if (live) timer = setTimeout(() => void check(), CHECK_MS);
    };
    // Not twice when React mounts an effect twice in development
    timer = setTimeout(() => {
      post<PaymentRequestDto>(`/orders/${id}/payment-request`, { kind, phone }).then(
        (made) => {
          if (!live) return;
          setRequest(made);
          timer = setTimeout(() => void check(), CHECK_MS);
        },
        (err: unknown) => live && setError(errorMessage(err)),
      );
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, kind, phone, attempt]);

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Order #${order.number} · ${formatINR(order.balancePaise)}`}
      footer={
        <>
          {error && (
            <Button
              variant="outline"
              onClick={() => {
                setError(null);
                setRequest(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          )}
          <Button variant="outline" onClick={onOtherWay}>
            Pay another way
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        {error && <Alert className="w-full text-left">{error}</Alert>}
        {!request && !error && <p role="status">Asking Razorpay…</p>}
        {request?.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- made by the gateway
          <img
            src={request.imageUrl}
            alt="UPI QR code to pay this order"
            className="max-h-[55dvh] w-72 rounded-xl bg-white object-contain"
            data-testid="upi-qr"
          />
        )}
        {request?.url && (
          <p>
            Sent to {ask.phone ?? order.customerPhone}:{' '}
            <a href={request.url} target="_blank" rel="noreferrer" className="underline">
              {request.url}
            </a>
          </p>
        )}
        {request && !error && (
          <p role="status" className="text-muted-foreground">
            Waiting for the payment. This closes by itself when it’s paid.
          </p>
        )}
      </div>
    </Dialog>
  );
}
