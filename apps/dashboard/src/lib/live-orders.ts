'use client';

import { ORDER_EVENTS, type OrderTicketDto } from '@brewops/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api } from './api';
import { useAuth } from './auth';
import { useLiveRoom, type LiveMessage, type LiveStatus } from './realtime';

/**
 * Orders of the current outlet, kept current by the live feed: a new or changed order is
 * merged into the list as it happens, no polling (TASKS P3-02).
 */
export function useLiveOrders(
  /** API path, e.g. /orders?scope=today or /orders/kitchen */
  query: string,
  options: {
    keep?: (ticket: OrderTicketDto) => boolean;
    onCreated?: (ticket: OrderTicketDto) => void;
    /** Reload the list on every event instead of merging (filtered or searched lists) */
    reload?: boolean;
  } = {},
): {
  orders: OrderTicketDto[];
  isLoading: boolean;
  error: unknown;
  status: LiveStatus;
  refetch: () => void;
} {
  const { outletId } = useAuth();
  const queryClient = useQueryClient();
  const key = ['orders', outletId, query];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<OrderTicketDto[]>(query),
    enabled: !!outletId,
  });
  const { keep, onCreated, reload } = options;

  const onMessage = useCallback(
    (message: LiveMessage) => {
      if (!Object.values(ORDER_EVENTS).includes(message.event as never)) return;
      const ticket = message.data as OrderTicketDto;
      if (reload) {
        void queryClient.invalidateQueries({ queryKey: ['orders', outletId, query] });
      } else
        queryClient.setQueryData<OrderTicketDto[]>(['orders', outletId, query], (current) => {
          if (!current) return current;
          const others = current.filter((o) => o.id !== ticket.id);
          if (keep && !keep(ticket)) return others;
          const existed = others.length !== current.length;
          return existed
            ? current.map((o) => (o.id === ticket.id ? ticket : o))
            : [ticket, ...current];
        });
      // Detail pages refresh too
      void queryClient.invalidateQueries({ queryKey: ['order', ticket.id] });
      if (message.event === ORDER_EVENTS.created) onCreated?.(ticket);
    },
    [queryClient, outletId, query, keep, onCreated, reload],
  );
  const status = useLiveRoom('orders', outletId, {
    onMessage,
    onResync: () => void list.refetch(),
  });

  return {
    orders: list.data ?? [],
    isLoading: list.isLoading,
    error: list.error,
    status,
    refetch: () => void queryClient.invalidateQueries({ queryKey: key }),
  };
}

/** "3 min", "1 h 5 min" */
export function ageLabel(from: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
