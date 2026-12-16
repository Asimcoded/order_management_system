'use client';

import type { DiningTableDto } from '@brewops/shared';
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
  Select,
} from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, download, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Dine-in tables and their QR codes (TASKS P2-07). */
export default function TablesPage() {
  const { me, outletId, can } = useAuth();
  const [outlet, setOutlet] = useState(outletId ?? me?.outlets[0]?.id ?? '');
  const tables = useQuery({
    queryKey: ['tables', outlet],
    queryFn: () => api<DiningTableDto[]>(`/outlets/${outlet}/tables`),
    enabled: !!outlet,
  });
  const [error, setError] = useState<string | null>(null);
  const edit = can('settings.update');

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await tables.refetch();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function addMany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const seats = Number(f.get('seats'));
    void run(() =>
      post(`/outlets/${outlet}/tables/bulk`, {
        prefix: String(f.get('prefix') ?? ''),
        from: Number(f.get('from')),
        to: Number(f.get('to')),
        seats: seats > 0 ? seats : null,
      }),
    );
  }

  async function printSheet() {
    setError(null);
    try {
      const pdf = await download(`/outlets/${outlet}/tables/qr.pdf`);
      window.open(URL.createObjectURL(pdf), '_blank', 'noopener');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Gate permission="settings.view">
      <PageHeader
        title="Tables & QR codes"
        description="Customers scan a table’s code to see the menu (and, later, order) from their seat."
        actions={
          <>
            <Select
              aria-label="Outlet"
              value={outlet}
              onChange={(e) => setOutlet(e.target.value)}
              className="w-auto"
            >
              {me?.outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <Button
              variant="outline"
              onClick={printSheet}
              disabled={!tables.data?.some((t) => t.isActive)}
            >
              Print QR codes
            </Button>
          </>
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card className="divide-y divide-border">
          {tables.isLoading && <Spinner />}
          {tables.data?.map((t) => (
            <div
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
            >
              <div>
                <p className="font-medium">
                  {t.name}{' '}
                  {t.seats && <span className="text-muted-foreground">· {t.seats} seats</span>}{' '}
                  {!t.isActive && <Badge tone="danger">off</Badge>}
                </p>
                <a
                  href={t.url}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all text-xs text-muted-foreground underline"
                >
                  {t.url}
                </a>
              </div>
              {edit && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      confirm(`New code for ${t.name}? The printed QR stops working.`) &&
                      run(() => post(`/tables/${t.id}/new-code`))
                    }
                  >
                    New code
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => run(() => patch(`/tables/${t.id}`, { isActive: !t.isActive }))}
                  >
                    {t.isActive ? 'Switch off' : 'Switch on'}
                  </Button>
                </div>
              )}
            </div>
          ))}
          {tables.data && !tables.data.length && (
            <p className="p-4 text-sm text-muted-foreground">No tables yet.</p>
          )}
        </Card>
        {edit && (
          <Card>
            <CardHeader>
              <CardTitle>Add tables</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={addMany} className="grid grid-cols-2 gap-3">
                <Field label="Name starts with" htmlFor="prefix" className="col-span-2">
                  <Input id="prefix" name="prefix" defaultValue="T" maxLength={10} />
                </Field>
                <Field label="From" htmlFor="from">
                  <Input
                    id="from"
                    name="from"
                    type="number"
                    min={1}
                    max={999}
                    defaultValue={1}
                    required
                  />
                </Field>
                <Field label="To" htmlFor="to">
                  <Input
                    id="to"
                    name="to"
                    type="number"
                    min={1}
                    max={999}
                    defaultValue={10}
                    required
                  />
                </Field>
                <Field label="Seats (optional)" htmlFor="seats" className="col-span-2">
                  <Input id="seats" name="seats" type="number" min={1} max={50} />
                </Field>
                <Button type="submit" className="col-span-2">
                  Add tables
                </Button>
                <p className="col-span-2 text-xs text-muted-foreground">
                  Names that already exist are skipped.
                </p>
              </form>
            </CardContent>
          </Card>
        )}
      </div>
    </Gate>
  );
}
