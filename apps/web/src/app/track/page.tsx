import type { Metadata } from 'next';
import { CodeForm } from './code-form';

export const metadata: Metadata = { title: 'Track your order' };

export default function TrackPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-6 py-10">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Where’s my order?</h1>
        <p className="mt-2 text-muted-foreground">Type the 4-character code from your receipt.</p>
      </div>
      <CodeForm />
    </main>
  );
}
