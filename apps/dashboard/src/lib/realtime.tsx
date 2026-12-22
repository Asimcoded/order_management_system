'use client';

import { SOCKET_PATH, type SocketRoomKind } from '@brewops/shared';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getAccessToken, refreshSession } from './api';

export interface LiveMessage<T = unknown> {
  id: string;
  event: string;
  data: T;
  at: string;
}

interface SubscribeAck {
  ok: boolean;
  error?: string;
  latestId?: string | null;
  missed?: LiveMessage[] | null;
}

export type LiveStatus = 'connecting' | 'live' | 'offline';

/**
 * Live events for one outlet room (TASKS P3-02). Every message is handed to `onMessage`.
 * After a reconnect the server replays what was missed; if too much was missed,
 * `onResync` is called so the screen reloads its list instead.
 */
export function useLiveRoom(
  room: SocketRoomKind,
  outletId: string | null | undefined,
  handlers: { onMessage: (message: LiveMessage) => void; onResync?: () => void },
): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    if (!outletId) return;
    let lastId: string | null = null;
    let refreshed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const retrySoon = () => {
      clearTimeout(retry);
      retry = setTimeout(() => {
        refreshed = false;
        socket.disconnect().connect();
      }, 10_000);
    };
    const socket: Socket = io({
      path: SOCKET_PATH,
      auth: (cb) => cb({ token: getAccessToken() }),
      reconnectionDelayMax: 10_000,
    });

    socket.on('connect', async () => {
      const ack = (await socket
        .timeout(10_000)
        .emitWithAck('subscribe', { room, outletId, since: lastId ?? undefined })
        .catch(() => null)) as SubscribeAck | null;
      if (!ack?.ok) {
        setStatus('offline');
        // No answer (server busy or restarting): try again. A refusal is final.
        if (!ack) retrySoon();
        return;
      }
      refreshed = false;
      setStatus('live');
      if (lastId && ack.missed === null) latest.current.onResync?.();
      for (const message of ack.missed ?? []) {
        lastId = message.id;
        latest.current.onMessage(message);
      }
      lastId = lastId ?? ack.latestId ?? null;
    });
    socket.on('connect_error', async () => {
      setStatus('offline');
      // A network problem: socket.io keeps retrying by itself
      if (socket.active) return;
      // The server refused us: the access token may have expired. Renew it, then connect again.
      if (!refreshed && (await refreshSession().catch(() => false))) {
        refreshed = true;
        socket.connect();
      } else {
        retrySoon();
      }
    });
    socket.on('disconnect', () => setStatus('offline'));
    socket.onAny((_event: string, message: LiveMessage) => {
      if (!message?.id) return;
      lastId = message.id;
      latest.current.onMessage(message);
    });
    return () => {
      clearTimeout(retry);
      socket.disconnect();
    };
  }, [room, outletId]);

  return status;
}

export function LiveDot({ status }: { status: LiveStatus }) {
  const label =
    status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting…' : 'Reconnecting…';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
      <span
        className={
          'size-2 rounded-full ' +
          (status === 'live'
            ? 'bg-emerald-500'
            : status === 'connecting'
              ? 'bg-amber-400'
              : 'bg-red-500')
        }
      />
      {label}
    </span>
  );
}
