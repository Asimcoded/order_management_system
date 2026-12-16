'use client';

import { Card, CardContent } from '@brewops/ui';
import { Gate, PageHeader } from '@/components/no-access';

export default function KitchenPage() {
  return (
    <Gate permission="kitchen.view">
      <PageHeader title="Kitchen" description="Live order tickets for this outlet." />
      <Card>
        <CardContent className="pt-6 text-sm text-muted-foreground">
          The kitchen display arrives with orders in Phase 4.
        </CardContent>
      </Card>
    </Gate>
  );
}
