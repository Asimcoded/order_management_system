'use client';

import { STOCK_EVENTS, type LowStockEvent } from '@brewops/shared';
import { Button } from '@brewops/ui';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useAuth } from '@/lib/auth';
import { useLiveRoom } from '@/lib/realtime';

/** "Milk is running low", on whichever screen someone who gets stock alerts is (TASKS P6-05). */
export function LowStockAlert() {
  const { outletId, can } = useAuth();
  const queryClient = useQueryClient();
  const [names, setNames] = useState<{ outletId: string; list: string[] } | null>(null);

  useLiveRoom('stock', outletId, {
    onMessage: (message) => {
      void queryClient.invalidateQueries({ queryKey: ['stock'] });
      if (message.event !== STOCK_EVENTS.low) return;
      const data = message.data as LowStockEvent;
      const added = data.ingredients.map((i) => i.name);
      setNames((now) => ({
        outletId: data.outletId,
        list: [...new Set([...(now?.outletId === data.outletId ? now.list : []), ...added])],
      }));
    },
    onResync: () => void queryClient.invalidateQueries({ queryKey: ['stock'] }),
  });

  if (!names || names.outletId !== outletId) return null;
  return (
    <div
      role="status"
      data-testid="low-stock"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-accent/50 bg-accent/15 px-4 py-2 text-sm"
    >
      <span className="flex-1">
        <strong>Running low:</strong> {names.list.join(', ')}
      </span>
      {can('stock.view_live') && (
        <Link href="/stock" className="font-medium underline underline-offset-2">
          Open stock
        </Link>
      )}
      <Button size="sm" variant="ghost" onClick={() => setNames(null)}>
        Dismiss
      </Button>
    </div>
  );
}
