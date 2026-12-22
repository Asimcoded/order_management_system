import type { MetadataRoute } from 'next';
import { siteOrigin } from '../lib/site';

export default async function robots(): Promise<MetadataRoute.Robots> {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/account', '/track/', '/preview'] },
    sitemap: `${await siteOrigin()}/sitemap.xml`,
  };
}
