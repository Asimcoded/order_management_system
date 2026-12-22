import {
  SITE_SOCIALS,
  WEEKDAYS,
  siteShareImage,
  type PublicSiteDto,
  type SiteOutletDto,
} from '@brewops/shared';

const cities = (site: PublicSiteDto) =>
  [...new Set(site.outlets.map((o) => o.city))].slice(0, 3).join(', ');

/** Title and description for search results: the café's own words, or made from what we know */
export function describeSite(site: PublicSiteDto): { title: string; description: string } {
  const where = cities(site);
  const { seo, hero } = site.content;
  const online = site.outlets.some((o) => o.acceptsOnlineOrders);
  return {
    title: seo.title || (where ? `${site.name}, café in ${where}` : site.name),
    description:
      seo.description ||
      [
        hero.subtitle.replace(/([^.!?])$/, '$1.'),
        `Menu, opening hours and directions for ${site.name}${where ? ` in ${where}` : ''}.`,
        online && 'Order online and pick up.',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 170),
  };
}

const DAY_NAMES = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
} as const;

const restaurant = (site: PublicSiteDto, o: SiteOutletDto, origin: string) => {
  const { hero, social } = site.content;
  const image = hero.image ? siteShareImage(hero.image, site.mediaBase) : '/share.png';
  const sameAs = SITE_SOCIALS.map((s) => social[s]).filter(Boolean);
  return {
    '@type': 'Restaurant',
    '@id': `${origin}/${o.slug}#restaurant`,
    name: site.outlets.length > 1 ? `${site.name}, ${o.name}` : site.name,
    url: `${origin}/`,
    image: new URL(image, origin).href,
    address: {
      '@type': 'PostalAddress',
      streetAddress: o.street,
      addressLocality: o.city,
      addressRegion: o.state || undefined,
      postalCode: o.pincode,
      addressCountry: 'IN',
    },
    telephone: o.phone ?? undefined,
    openingHoursSpecification: WEEKDAYS.flatMap((day) =>
      (o.hours[day] ?? []).map((p) => ({
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: `https://schema.org/${DAY_NAMES[day]}`,
        opens: p.open,
        closes: p.close,
      })),
    ),
    hasMenu: `${origin}/${o.slug}`,
    currenciesAccepted: 'INR',
    sameAs: sameAs.length ? sameAs : undefined,
    potentialAction: o.acceptsOnlineOrders
      ? { '@type': 'OrderAction', target: `${origin}/${o.slug}` }
      : undefined,
  };
};

/** schema.org data, one Restaurant per outlet, safe inside a <script> tag */
export const restaurantJsonLd = (site: PublicSiteDto, origin: string) =>
  JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': site.outlets.map((o) => restaurant(site, o, origin)),
  }).replaceAll('<', '\\u003c');
