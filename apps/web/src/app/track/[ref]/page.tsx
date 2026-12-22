import type { Metadata } from 'next';
import { Tracker } from './tracker';

/** The address holds the customer's pickup token: keep it out of search engines and referrers. */
export const metadata: Metadata = {
  title: 'Your order',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function TrackOrderPage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  return <Tracker key={ref} orderRef={ref} />;
}
