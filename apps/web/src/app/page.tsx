import { siteShareImage, type PublicSiteDto } from '@brewops/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Landing } from '../components/landing';
import { ProductHome } from '../components/product-home';
import { describeSite, restaurantJsonLd } from '../lib/seo';
import { findSite, isRootAddress, siteOrigin } from '../lib/site';

export async function generateMetadata(): Promise<Metadata> {
  const site = await findSite();
  if (!site) return {};
  const { title, description } = describeSite(site);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: '/' },
    openGraph: {
      title,
      description,
      url: '/',
      siteName: site.name,
      locale: 'en_IN',
      type: 'website',
      images: [{ url: shareImage(site), width: 1200, height: 630, alt: site.name }],
    },
    twitter: { card: 'summary_large_image' },
  };
}

const shareImage = (site: PublicSiteDto) =>
  site.content.hero.image ? siteShareImage(site.content.hero.image, site.mediaBase) : '/share.png';

export default async function HomePage() {
  const site = await findSite();
  if (!site) return (await isRootAddress()) ? <ProductHome /> : notFound();
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: restaurantJsonLd(site, await siteOrigin()) }}
      />
      <Landing site={site} />
    </>
  );
}
