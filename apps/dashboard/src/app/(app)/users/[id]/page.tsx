'use client';

import type { RoleAssignment, RoleDto, UserDto } from '@brewops/shared';
import { Alert, Button, Card, CardContent, CardHeader, CardTitle, Field, Input } from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { RoleAssignments } from '@/components/role-assignments';
import { api, errorMessage, patch, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { realmPermission } from '@/lib/nav';
import { StatusBadge } from '@/components/status-badge';

export default function UserEditorPage() {
  const { id } = useParams<{ id: string }>();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<RoleDto[]>('/roles') });
  const user = useQuery({
    queryKey: ['users', id],
    queryFn: () => api<UserDto>(`/users/${id}`),
    enabled: id !== 'new',
  });
  if (roles.isLoading || user.isLoading) return <Spinner />;
  return (
    <UserEditor key={user.data?.id ?? 'new'} initial={user.data} roleList={roles.data ?? []} />
  );
}

function UserEditor({ initial, roleList }: { initial?: UserDto; roleList: RoleDto[] }) {
  const { id } = useParams<{ id: string }>();
  const isNew = id === 'new';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { me, can } = useAuth();
  const platform = !!me?.user.isPlatform;
  const p = (tenant: string) => realmPermission(me, { tenant, platform: 'platform.users.manage' });

  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<RoleDto[]>('/roles') });
  const user = useQuery({
    queryKey: ['users', id],
    queryFn: () => api<UserDto>(`/users/${id}`),
    enabled: !isNew,
  });

  const [form, setForm] = useState({
    name: initial?.name ?? '',
    email: initial?.email ?? '',
    phone: initial?.phone ?? '',
    pin: '',
  });
  const [assignments, setAssignments] = useState<RoleAssignment[]>(() => {
    if (initial) return initial.roles.map((r) => ({ roleId: r.roleId, outletId: r.outletId }));
    const first = roleList.find((r) => !r.isSystem) ?? roleList[0];
    return first ? [{ roleId: first.id, outletId: null }] : [];
  });
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, done?: string) {
    setError(null);
    setMessage(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['users'] });
      if (done) setMessage(done);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const create = () =>
    run(async () => {
      const created = await post<UserDto>('/users', {
        name: form.name,
        email: form.email || undefined,
        phone: form.phone || undefined,
        pin: form.pin || undefined,
        roles: assignments,
      });
      router.push(`/users/${created.id}`);
    });

  const canUpdate = can(p('users.update'));
  const outlets = platform ? null : (me?.outlets ?? []);

  return (
    <Gate permission={isNew ? p('users.create') : p('users.view')}>
      <PageHeader
        title={isNew ? 'Add a person' : (user.data?.name ?? 'Person')}
        description={
          isNew
            ? 'With an email they get an invitation to set a password. A PIN lets them use the POS.'
            : undefined
        }
        actions={user.data && <StatusBadge user={user.data} />}
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {message && (
        <Alert tone="success" className="mb-4">
          {message}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field label="Name" htmlFor="name">
              <Input
                id="name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Email" htmlFor="email" hint="Needed to sign in with a password">
              <Input
                id="email"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            {!platform && (
              <Field label="Mobile" htmlFor="phone">
                <Input
                  id="phone"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </Field>
            )}
            {isNew && !platform && (
              <Field label="POS PIN (4–6 digits)" htmlFor="pin">
                <Input
                  id="pin"
                  inputMode="numeric"
                  maxLength={6}
                  value={form.pin}
                  onChange={(e) => setForm({ ...form, pin: e.target.value })}
                />
              </Field>
            )}
            {!isNew && canUpdate && (
              <Button
                className="self-start"
                onClick={() =>
                  run(
                    () =>
                      patch(`/users/${id}`, {
                        name: form.name,
                        email: form.email || null,
                        ...(platform ? {} : { phone: form.phone || null }),
                      }),
                    'Details saved',
                  )
                }
              >
                Save details
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Roles</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <RoleAssignments
              value={assignments}
              onChange={setAssignments}
              roles={roles.data ?? []}
              outlets={outlets}
              disabled={!isNew && !canUpdate}
            />
            {isNew ? (
              <Button onClick={create} disabled={!form.name.trim()}>
                Add person
              </Button>
            ) : (
              canUpdate && (
                <Button
                  className="self-start"
                  onClick={() =>
                    run(() => put(`/users/${id}/roles`, { roles: assignments }), 'Roles saved')
                  }
                >
                  Save roles
                </Button>
              )
            )}
          </CardContent>
        </Card>

        {!isNew && user.data && (
          <Card>
            <CardHeader>
              <CardTitle>Access</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {!platform && canUpdate && (
                <div className="flex flex-wrap items-end gap-2">
                  <Field
                    label={user.data.hasPin ? 'New PIN' : 'Set a PIN'}
                    htmlFor="new-pin"
                    className="flex-1"
                  >
                    <Input
                      id="new-pin"
                      inputMode="numeric"
                      maxLength={6}
                      value={form.pin}
                      onChange={(e) => setForm({ ...form, pin: e.target.value })}
                    />
                  </Field>
                  <Button
                    variant="outline"
                    onClick={() =>
                      run(() => put(`/users/${id}/pin`, { pin: form.pin }), 'PIN saved')
                    }
                  >
                    Save PIN
                  </Button>
                  {user.data.pinLocked && (
                    <Button
                      variant="outline"
                      onClick={() => run(() => post(`/users/${id}/unlock-pin`), 'PIN unlocked')}
                    >
                      Unlock PIN
                    </Button>
                  )}
                </div>
              )}
              {user.data.status === 'INVITED' && canUpdate && (
                <Button
                  variant="outline"
                  className="self-start"
                  onClick={() => run(() => post(`/users/${id}/invite`), 'Invitation sent')}
                >
                  Send the invitation again
                </Button>
              )}
              {can(p('users.deactivate')) &&
                (user.data.status === 'DEACTIVATED' ? (
                  <Button
                    variant="outline"
                    className="self-start"
                    onClick={() => run(() => post(`/users/${id}/reactivate`), 'Reactivated')}
                  >
                    Reactivate
                  </Button>
                ) : (
                  <Button
                    variant="danger"
                    className="self-start"
                    onClick={() =>
                      confirm(
                        `Deactivate ${user.data!.name}? They are signed out everywhere at once.`,
                      ) && run(() => post(`/users/${id}/deactivate`), 'Deactivated and signed out')
                    }
                  >
                    Deactivate
                  </Button>
                ))}
            </CardContent>
          </Card>
        )}
      </div>
    </Gate>
  );
}
