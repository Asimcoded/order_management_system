'use client';

import type { PermissionDto } from '@brewops/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
} from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage, patch, post } from '@/lib/api';

/** The permission catalog: rename labels, add custom café permissions (TASKS P1-16). */
export default function PermissionCatalogPage() {
  const perms = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<PermissionDto[]>('/platform/permissions'),
  });
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await perms.refetch();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function createCustom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    void run(async () => {
      await post('/platform/permissions', f);
      form.reset();
    });
  }

  return (
    <Gate permission="platform.permissions.manage">
      <PageHeader
        title="Permission catalog"
        description="Built-in keys come from the code; you can rename how they appear."
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Add a custom café permission</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={createCustom} className="grid gap-4 md:grid-cols-4">
            <Field label="Key" htmlFor="key" hint="custom.module.action">
              <Input id="key" name="key" required />
            </Field>
            <Field label="Module" htmlFor="module">
              <Input id="module" name="module" required />
            </Field>
            <Field label="Label" htmlFor="label">
              <Input id="label" name="label" required />
            </Field>
            <Field label="Description" htmlFor="description">
              <Input id="description" name="description" required />
            </Field>
            <Button type="submit" className="justify-self-start">
              Add permission
            </Button>
          </form>
        </CardContent>
      </Card>
      {perms.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {perms.data?.map((p) => (
            <div
              key={p.id}
              className="grid items-center gap-3 p-3 text-sm md:grid-cols-[16rem_1fr_auto]"
            >
              <div>
                <code className="text-xs">{p.key}</code>
                <div className="mt-1 flex gap-1">
                  <Badge tone={p.scope === 'PLATFORM' ? 'primary' : 'neutral'}>
                    {p.scope.toLowerCase()}
                  </Badge>
                  {p.feature !== 'core' && <Badge>{p.feature}</Badge>}
                  {!p.isSystem && <Badge tone="warning">custom</Badge>}
                  {!p.isActive && <Badge tone="danger">inactive</Badge>}
                </div>
              </div>
              <Input
                aria-label={`Label for ${p.key}`}
                defaultValue={p.label}
                onBlur={(e) =>
                  e.target.value !== p.label &&
                  run(() => patch(`/platform/permissions/${p.id}`, { label: e.target.value }))
                }
              />
              {!p.isSystem && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    run(() => patch(`/platform/permissions/${p.id}`, { isActive: !p.isActive }))
                  }
                >
                  {p.isActive ? 'Switch off' : 'Switch on'}
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}
    </Gate>
  );
}
