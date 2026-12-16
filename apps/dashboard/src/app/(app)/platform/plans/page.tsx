'use client';

import { PLAN_FEATURES, type PlanDto, type PlanFeature } from '@brewops/shared';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Checkbox } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Plans decide which modules (and so which permissions) a café can use. */
export default function PlansPage() {
  const { can } = useAuth();
  const plans = useQuery({ queryKey: ['plans'], queryFn: () => api<PlanDto[]>('/platform/plans') });
  const [error, setError] = useState<string | null>(null);

  async function toggle(plan: PlanDto, feature: PlanFeature, on: boolean) {
    setError(null);
    const features = on ? [...plan.features, feature] : plan.features.filter((f) => f !== feature);
    try {
      await put(`/platform/plans/${plan.id}/features`, { features });
      await plans.refetch();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Gate permission="platform.tenants.view">
      <PageHeader
        title="Plans"
        description="Changes apply to every café on the plan straight away."
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {plans.isLoading && <Spinner />}
      <div className="grid gap-4 md:grid-cols-3">
        {plans.data?.map((plan) => (
          <Card key={plan.id}>
            <CardHeader>
              <CardTitle>
                {plan.name} {plan.isInternal && <Badge>internal</Badge>}
              </CardTitle>
              <p className="text-sm text-muted-foreground">{plan.tenantCount} cafés</p>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {PLAN_FEATURES.map((feature) => (
                <label key={feature} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={plan.features.includes(feature)}
                    disabled={feature === 'core' || !can('platform.plans.manage')}
                    onChange={(e) => toggle(plan, feature, e.target.checked)}
                  />
                  {feature.replace('_', ' ')}
                </label>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </Gate>
  );
}
