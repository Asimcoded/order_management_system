import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Ordering } from '../../../../components/ordering';

/** Where a table's QR code leads. One page per table: nothing for search engines. */
export const metadata: Metadata = { title: 'Menu', robots: { index: false } };

export default async function TablePage({
  params,
}: {
  params: Promise<{ outlet: string; code: string }>;
}) {
  const { outlet, code } = await params;
  return (
    <Suspense>
      <Ordering key={code} outlet={outlet} tableCode={code} />
    </Suspense>
  );
}
