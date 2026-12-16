'use client';

import { GST_RATES_BP, type TaxClassDto } from '@brewops/shared';
import { Alert, Badge, Button, Card, Field, Input, Select } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** GST rates items are billed at. Restaurant service is 5% (SAC 996331). */
export default function TaxClassesPage() {
  const { can } = useAuth();
  const manage = can('menu.manage_pricing');
  const taxes = useQuery({
    queryKey: ['menu', 'tax-classes'],
    queryFn: () => api<TaxClassDto[]>('/menu/tax-classes'),
  });
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await taxes.refetch();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await post('/menu/tax-classes', {
        name: String(f.get('name')),
        rateBp: Number(f.get('rateBp')),
        sacHsnCode: String(f.get('sac')),
      });
      form.reset();
    });
  }

  if (taxes.isLoading) return <Spinner />;
  return (
    <>
      <PageHeader
        title="Tax classes"
        description="Each item is billed at its tax class’s GST rate. Bills keep the rate they were made with."
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      <Card className="mb-6 divide-y divide-border">
        {taxes.data?.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
            <div>
              <p className="font-medium">
                {t.name} {t.isDefault && <Badge tone="primary">default</Badge>}{' '}
                {!t.isActive && <Badge tone="danger">off</Badge>}
              </p>
              <p className="text-muted-foreground">
                GST {t.rateBp / 100}% · SAC/HSN {t.sacHsnCode}
              </p>
            </div>
            {manage && (
              <div className="flex gap-2">
                {!t.isDefault && t.isActive && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      run(() => patch(`/menu/tax-classes/${t.id}`, { isDefault: true }))
                    }
                  >
                    Make default
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    run(() => patch(`/menu/tax-classes/${t.id}`, { isActive: !t.isActive }))
                  }
                >
                  {t.isActive ? 'Switch off' : 'Switch on'}
                </Button>
              </div>
            )}
          </div>
        ))}
      </Card>
      {manage && (
        <Card className="p-4">
          <form onSubmit={create} className="grid items-end gap-3 md:grid-cols-4">
            <Field label="Name" htmlFor="tax-name">
              <Input id="tax-name" name="name" required placeholder="e.g. Packaged drinks 18%" />
            </Field>
            <Field label="GST rate" htmlFor="tax-rate">
              <Select id="tax-rate" name="rateBp" defaultValue={500}>
                {GST_RATES_BP.map((r) => (
                  <option key={r} value={r}>
                    {r / 100}%
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="SAC / HSN code" htmlFor="tax-sac">
              <Input
                id="tax-sac"
                name="sac"
                required
                defaultValue="996331"
                inputMode="numeric"
                maxLength={8}
              />
            </Field>
            <Button type="submit">Add tax class</Button>
          </form>
        </Card>
      )}
    </>
  );
}
