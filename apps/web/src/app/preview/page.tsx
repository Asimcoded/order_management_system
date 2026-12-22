import type { Metadata } from 'next';
import { requireSite } from '../../lib/site';
import { Preview } from './preview';

export const metadata: Metadata = { title: 'Preview', robots: { index: false } };

/** Shown inside the website editor of the dashboard, with changes that aren't saved yet */
export default async function PreviewPage() {
  return <Preview saved={await requireSite()} />;
}
