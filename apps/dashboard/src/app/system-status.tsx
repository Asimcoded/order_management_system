'use client';

import { formatIst } from '@brewops/shared';
import { cn } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

interface Health {
  status: 'ok' | 'degraded';
  checks: { db: 'up' | 'down'; redis: 'up' | 'down' };
  time: string;
}

function Dot({ up }: { up: boolean }) {
  return (
    <span className={cn('inline-block size-2.5 rounded-full', up ? 'bg-success' : 'bg-danger')} />
  );
}

/** Shows whether the API, database and Redis are reachable. Proves the dashboard ↔ API wiring. */
export function SystemStatus() {
  const { data, isError, isPending } = useQuery({
    queryKey: ['health'],
    queryFn: () => api<Health>('/health'),
    refetchInterval: 15_000,
  });

  if (isPending) return <p className="text-sm text-muted-foreground">Checking system status…</p>;
  if (isError) {
    return (
      <p className="flex items-center gap-2 text-sm text-danger">
        <Dot up={false} /> API unreachable. Is it running on port 4000?
      </p>
    );
  }

  return (
    <ul className="flex flex-col gap-2 text-sm">
      <li className="flex items-center gap-2">
        <Dot up={data.checks.db === 'up'} /> Database
      </li>
      <li className="flex items-center gap-2">
        <Dot up={data.checks.redis === 'up'} /> Redis
      </li>
      <li className="text-muted-foreground">Checked {formatIst(new Date(data.time))} IST</li>
    </ul>
  );
}
