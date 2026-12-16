'use client';

import { GST_STATES, type PlanDto, type TenantSummaryDto } from '@brewops/shared';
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
import { api, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Platform: cafés on the platform — create, change plan, suspend (TASKS P1-16). */
export default function CafesPage() {
  const { can } = useAuth();
  const manage = can('platform.tenants.manage');
  const tenants = useQuery({
    queryKey: ['tenants'],
    queryFn: () => api<TenantSummaryDto[]>('/platform/tenants'),
  });
  const plans = useQuery({ queryKey: ['plans'], queryFn: () => api<PlanDto[]>('/platform/plans') });
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await tenants.refetch();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    await run(async () => {
      await post('/platform/tenants', {
        name: f.name,
        slug: f.slug,
        planCode: f.planCode,
        owner: { name: f.ownerName, email: f.ownerEmail },
        outlet: {
          name: f.outletName,
          legalName: f.legalName,
          addressLine1: f.address,
          city: f.city,
          stateCode: f.stateCode,
          pincode: f.pincode,
          gstRegistrationType: f.gstin ? 'REGULAR' : 'UNREGISTERED',
          gstin: f.gstin || undefined,
          pricesIncludeTax: true,
          invoicePrefix: f.invoicePrefix,
        },
      });
      setCreating(false);
    });
  }

  return (
    <Gate permission="platform.tenants.view">
      <PageHeader
        title="Cafés"
        actions={
          manage && (
            <Button onClick={() => setCreating((c) => !c)}>
              {creating ? 'Cancel' : 'New café'}
            </Button>
          )
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {creating && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>New café</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={create} className="grid gap-4 md:grid-cols-3">
              <Field label="Café name" htmlFor="name">
                <Input id="name" name="name" required />
              </Field>
              <Field label="Address (slug)" htmlFor="slug" hint="slug.brewops.in">
                <Input id="slug" name="slug" required />
              </Field>
              <Field label="Plan" htmlFor="planCode">
                <Select id="planCode" name="planCode">
                  {plans.data?.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Owner name" htmlFor="ownerName">
                <Input id="ownerName" name="ownerName" required />
              </Field>
              <Field label="Owner email" htmlFor="ownerEmail" hint="Gets an invitation">
                <Input id="ownerEmail" name="ownerEmail" type="email" required />
              </Field>
              <Field label="First outlet" htmlFor="outletName">
                <Input id="outletName" name="outletName" defaultValue="Main" required />
              </Field>
              <Field label="Legal name" htmlFor="legalName">
                <Input id="legalName" name="legalName" required />
              </Field>
              <Field label="Street address" htmlFor="address">
                <Input id="address" name="address" required />
              </Field>
              <Field label="City" htmlFor="city">
                <Input id="city" name="city" required />
              </Field>
              <Field label="State" htmlFor="stateCode">
                <Select id="stateCode" name="stateCode" defaultValue="29">
                  {Object.entries(GST_STATES).map(([code, n]) => (
                    <option key={code} value={code}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="PIN code" htmlFor="pincode">
                <Input id="pincode" name="pincode" required maxLength={6} />
              </Field>
              <Field label="GSTIN (optional)" htmlFor="gstin">
                <Input id="gstin" name="gstin" maxLength={15} />
              </Field>
              <Field label="Invoice prefix" htmlFor="invoicePrefix" hint="1–3 letters/digits">
                <Input id="invoicePrefix" name="invoicePrefix" maxLength={3} required />
              </Field>
              <Button type="submit" className="self-end md:col-span-3 md:justify-self-start">
                Create café
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
      {tenants.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {tenants.data?.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <p className="font-medium">
                  {t.name}{' '}
                  <Badge tone={t.status === 'SUSPENDED' ? 'danger' : 'success'}>
                    {t.status.toLowerCase()}
                  </Badge>
                </p>
                <p className="text-sm text-muted-foreground">
                  {t.slug} · {t.outletCount} outlets · {t.userCount} staff
                </p>
              </div>
              {manage && (
                <div className="flex gap-2">
                  <Select
                    aria-label={`Plan for ${t.name}`}
                    value={t.planCode}
                    onChange={(e) =>
                      run(() =>
                        patch(`/platform/tenants/${t.id}/plan`, { planCode: e.target.value }),
                      )
                    }
                  >
                    {plans.data?.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant={t.status === 'SUSPENDED' ? 'outline' : 'danger'}
                    onClick={() =>
                      (t.status === 'SUSPENDED' ||
                        confirm(`Suspend ${t.name}? All staff are signed out.`)) &&
                      run(() =>
                        patch(`/platform/tenants/${t.id}/status`, {
                          status: t.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED',
                        }),
                      )
                    }
                  >
                    {t.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </Card>
      )}
    </Gate>
  );
}
