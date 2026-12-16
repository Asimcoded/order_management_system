'use client';

import type { PosDeviceDto } from '@brewops/shared';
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
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, del, errorMessage, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Registers the browser in use as a POS for an outlet, so staff can sign in with a PIN there. */
export default function DevicesPage() {
  const { me, outletId } = useAuth();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => api<PosDeviceDto[]>('/devices'),
  });
  const [name, setName] = useState('Counter tablet');
  const [outlet, setOutlet] = useState(outletId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, message: string) {
    setError(null);
    setDone(null);
    try {
      await action();
      await devices.refetch();
      setDone(message);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Gate permission="devices.manage">
      <PageHeader
        title="POS devices"
        description="PIN sign-in only works on devices registered here."
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {done && (
        <Alert tone="success" className="mb-4">
          {done}
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Register this device</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Field label="Name" htmlFor="device-name">
              <Input id="device-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Outlet" htmlFor="device-outlet">
              <Select id="device-outlet" value={outlet} onChange={(e) => setOutlet(e.target.value)}>
                {me?.outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              className="self-start"
              onClick={() =>
                run(
                  () => post('/devices', { name, outletId: outlet }),
                  'This browser is now a POS. Staff can use the PIN pad.',
                )
              }
            >
              Register this browser
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Registered devices</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col divide-y divide-border">
            {devices.isLoading && <Spinner />}
            {devices.data?.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                <div>
                  <p className="font-medium">
                    {d.name} {d.revokedAt && <Badge tone="danger">Removed</Badge>}
                  </p>
                  <p className="text-muted-foreground">
                    {d.outletName}
                    {d.lastSeenAt &&
                      ` · last used ${new Date(d.lastSeenAt).toLocaleString('en-IN')}`}
                  </p>
                </div>
                {!d.revokedAt && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => run(() => del(`/devices/${d.id}`), `${d.name} removed`)}
                  >
                    Remove
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </Gate>
  );
}
