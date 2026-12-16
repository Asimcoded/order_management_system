'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@brewops/ui';
import { Gate, PageHeader } from '@/components/no-access';
import { SystemStatus } from '@/components/system-status';
import { useAuth } from '@/lib/auth';

export default function HomePage() {
  const { me } = useAuth();
  return (
    <Gate permission="dashboard.view">
      <PageHeader
        title={`Welcome, ${me?.user.name ?? ''}`}
        description="Orders, menu and reports arrive in the next phases."
      />
      <Card className="max-w-md">
        <CardHeader>
          <CardTitle>System status</CardTitle>
        </CardHeader>
        <CardContent>
          <SystemStatus />
        </CardContent>
      </Card>
    </Gate>
  );
}
