'use client';

import type { PermissionDto, RoleDto } from '@brewops/shared';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, del, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { realmPermission } from '@/lib/nav';

/**
 * Role editor (TASKS P1-15): permissions grouped by module with "select all", limited to what the
 * café's plan includes. You can only tick permissions you hold yourself (the API enforces it too).
 */
export default function RoleEditorPage() {
  const { id } = useParams<{ id: string }>();
  const role = useQuery({
    queryKey: ['roles', id],
    queryFn: () => api<RoleDto>(`/roles/${id}`),
    enabled: id !== 'new',
  });
  if (role.isLoading) return <Spinner />;
  return <RoleEditor key={role.data?.id ?? 'new'} initial={role.data} />;
}

function RoleEditor({ initial }: { initial?: RoleDto }) {
  const { id } = useParams<{ id: string }>();
  const isNew = id === 'new';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { me, can } = useAuth();
  const view = realmPermission(me, { tenant: 'roles.view', platform: 'platform.users.manage' });
  const manage = can(
    realmPermission(me, { tenant: 'roles.manage', platform: 'platform.users.manage' }),
  );

  const perms = useQuery({
    queryKey: ['permissions'],
    queryFn: () => api<PermissionDto[]>('/permissions'),
  });
  const role = useQuery({
    queryKey: ['roles', id],
    queryFn: () => api<RoleDto>(`/roles/${id}`),
    enabled: !isNew,
  });

  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set(initial?.permissions ?? []));
  /** Discount limit in percent as typed ("" = no limit) */
  const [discountLimit, setDiscountLimit] = useState(
    initial?.maxDiscountBp == null ? '' : String(initial.maxDiscountBp / 100),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const modules = useMemo(() => {
    const groups = new Map<string, PermissionDto[]>();
    for (const p of perms.data ?? []) groups.set(p.module, [...(groups.get(p.module) ?? []), p]);
    return [...groups.entries()];
  }, [perms.data]);

  const locked = !manage || !!role.data?.isSystem;
  const held = (key: string) => !!me?.isOwner || !!me?.permissions.includes(key);

  function toggle(keys: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
      return next;
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const limit = discountLimit.trim();
      const percent = Number(limit);
      if (limit && (!Number.isFinite(percent) || percent < 0 || percent > 100)) {
        throw new Error('The discount limit must be between 0 and 100%');
      }
      const body = {
        name,
        description: description || undefined,
        permissions: [...selected],
        ...(me?.user.isPlatform ? {} : { maxDiscountBp: limit ? Math.round(percent * 100) : null }),
      };
      const saved = isNew
        ? await post<RoleDto>('/roles', body)
        : await patch<RoleDto>(`/roles/${id}`, body);
      await queryClient.invalidateQueries({ queryKey: ['roles'] });
      router.push(`/roles/${saved.id}`);
      if (!isNew) setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete the role “${name}”?`)) return;
    try {
      await del(`/roles/${id}`);
      await queryClient.invalidateQueries({ queryKey: ['roles'] });
      router.push('/roles');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (perms.isLoading || role.isLoading) return <Spinner />;

  return (
    <Gate permission={view}>
      <PageHeader
        title={isNew ? 'New role' : (role.data?.name ?? 'Role')}
        description={
          role.data?.isSystem
            ? 'System role: always has every permission and can’t be renamed or deleted.'
            : `${selected.size} permissions selected`
        }
        actions={
          manage &&
          !role.data?.isSystem && (
            <>
              {!isNew && (
                <Button variant="outline" onClick={remove}>
                  Delete
                </Button>
              )}
              <Button onClick={save} disabled={saving || !name.trim()}>
                {saving ? 'Saving…' : 'Save role'}
              </Button>
            </>
          )
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      <Card className="mb-6">
        <CardContent className="grid gap-4 pt-6 md:grid-cols-2">
          <Field label="Name" htmlFor="role-name">
            <Input
              id="role-name"
              value={name}
              disabled={locked}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Description" htmlFor="role-description">
            <Input
              id="role-description"
              value={description}
              disabled={locked}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          {!me?.user.isPlatform && selected.has('orders.apply_discount') && (
            <Field
              label="Largest discount without a manager (%)"
              htmlFor="role-discount"
              hint="Bigger discounts need a manager’s PIN at the counter. Leave empty for no limit."
            >
              <Input
                id="role-discount"
                inputMode="decimal"
                value={discountLimit}
                disabled={locked}
                placeholder="No limit"
                onChange={(e) => setDiscountLimit(e.target.value)}
              />
            </Field>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {modules.map(([module, list]) => {
          const keys = list.map((p) => p.key);
          const all = keys.every((k) => selected.has(k));
          const allowed = keys.filter(held);
          return (
            <Card key={module}>
              <CardHeader className="flex-row items-center justify-between pb-2">
                <CardTitle className="text-base capitalize">{module}</CardTitle>
                {!locked && allowed.length > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={all}
                      onChange={(e) => toggle(allowed, e.target.checked)}
                      aria-label={`Select all ${module}`}
                    />
                    Select all
                  </label>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {list.map((p) => (
                  <label key={p.key} className="flex items-start gap-3 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={selected.has(p.key)}
                      disabled={locked || !held(p.key)}
                      onChange={(e) => toggle([p.key], e.target.checked)}
                      aria-label={p.label}
                    />
                    <span>
                      <span className="font-medium">{p.label}</span>
                      <span className="block text-muted-foreground">{p.description}</span>
                    </span>
                  </label>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </Gate>
  );
}
