import { Button, Card, CardContent, CardHeader, CardTitle } from '@brewops/ui';
import { SystemStatus } from './system-status';

/** Placeholder start screen (Phase 0). Sign-in, roles and users arrive in Phase 1. */
export default function DashboardHome() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6">
      <div>
        <p className="text-sm font-medium text-muted-foreground">BrewOps</p>
        <h1 className="text-3xl font-semibold tracking-tight">Staff sign-in</h1>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Coming in Phase 1</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm text-muted-foreground">
          <p>Email + password for managers, and a quick PIN pad for the counter.</p>
          <Button size="lg" disabled className="w-full">
            Sign in
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>System status</CardTitle>
        </CardHeader>
        <CardContent>
          <SystemStatus />
        </CardContent>
      </Card>
    </main>
  );
}
