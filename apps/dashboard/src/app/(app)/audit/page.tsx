'use client';

import type { AuditLogDto, Paginated } from '@brewops/shared';
import { formatIst } from '@brewops/shared';
import { Button, Card, Select } from '@brewops/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { realmPermission } from '@/lib/nav';

const ENTITIES = [
  '',
  'role',
  'user',
  'outlet',
  'pos_device',
  'session',
  'tenant',
  'plan',
  'permission',
];

function summary(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export default function AuditPage() {
  const { me } = useAuth();
  const [entity, setEntity] = useState('');
  const logs = useInfiniteQuery({
    queryKey: ['audit', entity],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<Paginated<AuditLogDto>>(
        `/audit?limit=50${entity ? `&entity=${entity}` : ''}${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = logs.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Gate
      permission={realmPermission(me, { tenant: 'audit.view', platform: 'platform.tenants.view' })}
    >
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Entries can’t be edited or deleted."
        actions={
          <Select aria-label="Filter" value={entity} onChange={(e) => setEntity(e.target.value)}>
            {ENTITIES.map((e) => (
              <option key={e} value={e}>
                {e ? e.replace('_', ' ') : 'Everything'}
              </option>
            ))}
          </Select>
        }
      />
      {logs.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {items.map((log) => (
            <div key={log.id} className="grid gap-1 p-4 text-sm md:grid-cols-[12rem_1fr]">
              <div className="text-muted-foreground">
                <p>{formatIst(new Date(log.createdAt))}</p>
                <p>{log.userName ?? 'System'}</p>
              </div>
              <div>
                <p className="font-medium">{log.action}</p>
                {log.before != null && (
                  <p className="break-all text-muted-foreground">Before: {summary(log.before)}</p>
                )}
                {log.after != null && (
                  <p className="break-all text-muted-foreground">After: {summary(log.after)}</p>
                )}
              </div>
            </div>
          ))}
          {!items.length && <p className="p-4 text-sm text-muted-foreground">Nothing here yet.</p>}
        </Card>
      )}
      {logs.hasNextPage && (
        <Button variant="outline" className="mt-4" onClick={() => void logs.fetchNextPage()}>
          Load more
        </Button>
      )}
    </Gate>
  );
}
