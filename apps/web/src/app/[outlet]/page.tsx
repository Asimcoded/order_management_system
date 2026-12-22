import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Ordering } from '../../components/ordering';
import { findMenu, findSite } from '../../lib/site';

type Props = { params: Promise<{ outlet: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { outlet } = await params;
  const [menu, site] = await Promise.all([findMenu(outlet), findSite()]);
  if (!menu || !site) return {};
  const one = site.outlets.length === 1;
  const where = one ? menu.outlet.city : `${menu.outlet.name}, ${menu.outlet.city}`;
  const sections = menu.categories.slice(0, 5).map((c) => c.name);
  return {
    title: `Menu, ${where}`,
    description: `Menu and prices of ${site.name} in ${where}${sections.length ? `: ${sections.join(', ')}` : ''}.`,
    alternates: { canonical: `/${outlet}` },
  };
}

/** The menu is in the page from the server: quick to show, and search engines can read it */
export default async function OutletPage({ params }: Props) {
  const { outlet } = await params;
  const [menu, site] = await Promise.all([findMenu(outlet), findSite()]);
  if (!menu || !site) notFound();
  const title = site.outlets.length === 1 ? site.name : `${site.name}, ${menu.outlet.name}`;
  return (
    <Suspense>
      <Ordering key={outlet} outlet={outlet} initialMenu={menu} title={title} />
    </Suspense>
  );
}
