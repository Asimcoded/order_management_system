'use client';

import type { UserDto } from '@brewops/shared';
import { Badge, Card, buttonVariants } from '@brewops/ui';
import { StatusBadge } from '@/components/status-badge';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { realmPermission } from '@/lib/nav';

export default function UsersPage() {
  const { me, can } = useAuth();
  const view = realmPermission(me, { tenant: 'users.view', platform: 'platform.users.manage' });
  const create = realmPermission(me, { tenant: 'users.create', platform: 'platform.users.manage' });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserDto[]>('/users') });

  return (
    <Gate permission={view}>
      <PageHeader
        title={me?.user.isPlatform ? 'Platform team' : 'Staff'}
        description="People who can sign in, and their roles in each outlet."
        actions={
          can(create) && (
            <Link href="/users/new" className={buttonVariants()}>
              Add person
            </Link>
          )
        }
      />
      {users.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {users.data?.map((user) => (
            <Link
              key={user.id}
              href={`/users/${user.id}`}
              className="flex flex-wrap items-center justify-between gap-4 p-4 hover:bg-muted/50"
            >
              <div>
                <p className="font-medium">
                  {user.name} <StatusBadge user={user} />
                </p>
                <p className="text-sm text-muted-foreground">
                  {[user.email, user.phone, user.hasPin && 'PIN'].filter(Boolean).join(' · ')}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {user.roles.map((r) => (
                  <Badge key={`${r.roleId}:${r.outletId}`}>
                    {r.roleName}
                    {r.outletName ? ` · ${r.outletName}` : ''}
                  </Badge>
                ))}
              </div>
            </Link>
          ))}
        </Card>
      )}
    </Gate>
  );
}
