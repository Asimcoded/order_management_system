'use client';

import { GST_STATES, type OutletDto } from '@brewops/shared';
import { Badge, Card, buttonVariants } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function OutletsPage() {
  const { can } = useAuth();
  const outlets = useQuery({ queryKey: ['outlets'], queryFn: () => api<OutletDto[]>('/outlets') });
  return (
    <Gate permission="settings.view">
      <PageHeader
        title="Outlets & GST"
        description="Billing details printed on every invoice."
        actions={
          can('outlets.manage') && (
            <Link href="/settings/outlets/new" className={buttonVariants()}>
              New outlet
            </Link>
          )
        }
      />
      {outlets.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-border">
          {outlets.data?.map((o) => (
            <Link
              key={o.id}
              href={`/settings/outlets/${o.id}`}
              className="flex flex-wrap justify-between gap-4 p-4 hover:bg-muted/50"
            >
              <div>
                <p className="font-medium">
                  {o.name} {!o.isActive && <Badge tone="danger">Closed</Badge>}
                </p>
                <p className="text-sm text-muted-foreground">
                  {o.city}, {GST_STATES[o.stateCode]}
                </p>
              </div>
              <div className="text-right text-sm text-muted-foreground">
                <p>
                  {o.gstin ??
                    (o.gstRegistrationType === 'UNREGISTERED'
                      ? 'Not GST registered'
                      : 'GSTIN missing')}
                </p>
                <p>Invoice prefix {o.invoicePrefix}</p>
              </div>
            </Link>
          ))}
        </Card>
      )}
    </Gate>
  );
}
