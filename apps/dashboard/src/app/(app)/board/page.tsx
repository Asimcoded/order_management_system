'use client';

import { TRACKER_EVENTS, type BoardEntryDto } from '@brewops/shared';
import { Alert, Button, cn } from '@brewops/ui';
import { useChime } from '@brewops/ui/chime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gate } from '@/components/no-access';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { backHref } from '@/lib/nav';
import { LiveDot, useLiveRoom, type LiveMessage } from '@/lib/realtime';

const ON_BOARD = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

/** Pickup TV board (TASKS P4-04): codes only, no names. Runs unattended for the whole day. */
export default function BoardPage() {
  return (
    <Gate permission="tracker.board_view">
      <Board />
    </Gate>
  );
}

function Board() {
  const { me, outletId } = useAuth();
  const back = backHref(me);
  const queryClient = useQueryClient();
  const chime = useChime();
  const root = useRef<HTMLDivElement>(null);
  const fullScreen = useFullScreen();

  const board = useQuery({
    queryKey: ['board', outletId],
    queryFn: () => api<BoardEntryDto[]>('/tracker/board'),
    enabled: !!outletId,
    // Live messages keep it current; this also drops codes nobody collected for a day
    refetchInterval: 5 * 60_000,
  });
  const { play } = chime;
  const onMessage = useCallback(
    (message: LiveMessage) => {
      if (message.event !== TRACKER_EVENTS.board) return;
      const entry = message.data as BoardEntryDto;
      queryClient.setQueryData<BoardEntryDto[]>(['board', outletId], (current = []) => {
        if (!ON_BOARD.includes(entry.status)) return current.filter((e) => e.code !== entry.code);
        return current.some((e) => e.code === entry.code)
          ? current.map((e) => (e.code === entry.code ? entry : e))
          : [...current, entry];
      });
      if (entry.status === 'READY') play();
    },
    [queryClient, outletId, play],
  );
  const status = useLiveRoom('board', outletId, {
    onMessage,
    onResync: () => void board.refetch(),
  });

  const entries = board.data ?? [];
  const preparing = entries.filter((e) => e.status !== 'READY');
  const ready = entries
    .filter((e) => e.status === 'READY')
    .sort((a, b) => b.statusChangedAt.localeCompare(a.statusChangedAt));
  const outlet = me?.outlets.find((o) => o.id === outletId)?.name;

  return (
    <div ref={root} className="dark flex h-dvh flex-col bg-background text-foreground">
      <header className="flex items-center gap-3 px-[2vw] py-3">
        {back && !fullScreen && (
          <Link
            href={back}
            className="rounded-lg px-2 py-1 hover:bg-muted"
            aria-label="Back to the dashboard"
          >
            ←
          </Link>
        )}
        <h1 className="mr-auto text-xl font-semibold">{outlet ?? 'Pickup'}</h1>
        {/* On the TV the connection is only mentioned when it is down */}
        {(!fullScreen || status !== 'live') && <LiveDot status={status} />}
        {!fullScreen && (
          <>
            <Button variant="outline" size="sm" aria-pressed={chime.on} onClick={chime.toggle}>
              {chime.on ? 'Sound on' : 'Turn sound on'}
            </Button>
            <Button size="sm" onClick={() => void root.current?.requestFullscreen()}>
              Full screen
            </Button>
          </>
        )}
      </header>
      {board.error && !board.data && (
        <div className="px-[2vw]">
          <Alert>{errorMessage(board.error)}</Alert>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-2">
        <Column title="Preparing" entries={preparing} empty="Nothing being prepared" />
        <Column title="Ready" entries={ready} empty="Your code shows here when it’s ready" ready />
      </div>
    </div>
  );
}

function Column({
  title,
  entries,
  empty,
  ready = false,
}: {
  title: string;
  entries: BoardEntryDto[];
  empty: string;
  ready?: boolean;
}) {
  // Fewer codes are shown bigger, so they can be read from the back of the room
  const size =
    entries.length <= 6
      ? 'text-[6vw]'
      : entries.length <= 12
        ? 'text-[4.5vw]'
        : entries.length <= 24
          ? 'text-[3.2vw]'
          : 'text-[2.4vw]';
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-h-0 flex-col gap-[2vh] overflow-hidden px-[2vw] py-[2vh]',
        ready ? 'bg-[oklch(0.36_0.09_150)] text-white' : 'border-t border-border',
      )}
    >
      <h2 className="text-[2.6vw] font-semibold">{title}</h2>
      {entries.length === 0 ? (
        <p className="text-[1.6vw] opacity-70">{empty}</p>
      ) : (
        <ul className="flex flex-wrap content-start gap-x-[3vw] gap-y-[1vh]" aria-live="polite">
          {entries.map((e) => (
            <li
              key={e.code}
              className={cn(
                'font-mono leading-tight font-bold tracking-wider',
                size,
                !ready && 'opacity-80',
              )}
            >
              {e.code}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Whether the page is full screen; while it is, the TV is kept from going to sleep. */
function useFullScreen(): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const onChange = () => setActive(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      const got = await navigator.wakeLock.request('screen').catch(() => null);
      if (stopped) void got?.release();
      else lock = got;
    };
    void acquire();
    // The browser drops the lock whenever the page is hidden
    document.addEventListener('visibilitychange', acquire);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [active]);
  return active;
}
