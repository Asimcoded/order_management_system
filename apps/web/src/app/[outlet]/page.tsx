import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Ordering } from '../../components/ordering';

export const metadata: Metadata = { title: 'Menu' };

export default async function OutletPage({ params }: { params: Promise<{ outlet: string }> }) {
  const { outlet } = await params;
  return (
    <Suspense>
      <Ordering key={outlet} outlet={outlet} />
    </Suspense>
  );
}
