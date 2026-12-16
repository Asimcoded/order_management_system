'use client';

import type { RoleDto } from '@brewops/shared';
import { Badge, Card, buttonVariants } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { realmPermission } from '@/lib/nav';

export default function RolesPage() {
  const { me, can } = useAuth();
  const view = realmPermission(me, { tenant: 'roles.view', platform: 'platform.users.manage' });
  const manage = realmPermission(me, { tenant: 'roles.manage', platform: 'platform.users.manage' });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<RoleDto[]>('/roles') });

  return (
    <Gate permission={view}>
      <PageHeader
        title={me?.user.isPlatform ? 'Team roles' : 'Roles & permissions'}
        description="A role is a set of permissions. Give people roles on the Staff page."
        actions={
          can(manage) && (
            <Link href="/roles/new" className={buttonVariants()}>
              New role
            </Link>
          )
        }
      />
      {roles.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {roles.data?.map((role) => (
            <Link
              key={role.id}
              href={`/roles/${role.id}`}
              className="flex items-center justify-between gap-4 p-4 hover:bg-muted/50"
            >
              <div>
                <p className="font-medium">
                  {role.name} {role.isSystem && <Badge tone="primary">System</Badge>}
                </p>
                <p className="text-sm text-muted-foreground">{role.description}</p>
              </div>
              <div className="shrink-0 text-right text-sm text-muted-foreground">
                <p>{role.permissions.length} permissions</p>
                <p>{role.userCount} people</p>
              </div>
            </Link>
          ))}
        </Card>
      )}
    </Gate>
  );
}
