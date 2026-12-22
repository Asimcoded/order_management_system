import { SITE_POLICIES } from '@brewops/shared';
import type { MetadataRoute } from 'next';
import { findSite, siteOrigin } from '../lib/site';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [site, origin] = await Promise.all([findSite(), siteOrigin()]);
  if (!site) return [{ url: `${origin}/` }];
  return [
    '/',
    ...(site.outlets.length > 1 ? ['/order'] : []),
    ...site.outlets.map((o) => `/${o.slug}`),
    ...SITE_POLICIES.filter((p) => site.content.policies[p]).map((p) => `/${p}`),
  ].map((path) => ({ url: origin + path }));
}
