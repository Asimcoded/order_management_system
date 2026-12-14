import { Button, Card, CardContent, CardHeader, CardTitle } from '@brewops/ui';

/**
 * Placeholder home page (Phase 0). The real café landing template arrives in Phase 7,
 * online ordering in Phase 5 and the tracker in Phase 4.
 */
const features = [
  {
    title: 'Counter & kitchen',
    body: 'Fast POS, kitchen display and GST bills that your CA will approve.',
  },
  {
    title: 'Pickup codes',
    body: 'Customers get a code and QR, watch the board, and collect when ready.',
  },
  {
    title: 'Live stock',
    body: 'Recipes deduct ingredients with every order and warn before you run out.',
  },
];

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-16 px-6 py-20">
      <section className="flex flex-col items-start gap-6">
        <span className="rounded-full bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
          Pilot in progress
        </span>
        <h1 className="max-w-2xl text-4xl font-semibold tracking-tight sm:text-6xl">
          Run your café, not your paperwork.
        </h1>
        <p className="max-w-xl text-lg text-muted-foreground">
          Orders, GST billing, pickup tracking and live stock in one place, built for coffee shops
          and small restaurants in India.
        </p>
        <Button size="lg" disabled>
          Coming soon
        </Button>
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        {features.map((f) => (
          <Card key={f.title}>
            <CardHeader>
              <CardTitle>{f.title}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">{f.body}</CardContent>
          </Card>
        ))}
      </section>
    </main>
  );
}
