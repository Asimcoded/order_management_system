import {
  DEFAULT_BRAND_COLOR,
  brandColors,
  siteImageSources,
  type PublicSiteDto,
} from '@brewops/shared';
import { cn } from '@brewops/ui';
import type { Metadata, Viewport } from 'next';
import { Anek_Latin, Baloo_2, Rozha_One } from 'next/font/google';
import type { ReactNode } from 'react';
import { findSite, siteOrigin } from '../lib/site';
import { FONT_CLASS, themeCss } from '../lib/theme';
import './globals.css';

// Three families from Indian type foundries: Ek Type (Anek, Baloo) and Indian Type Foundry (Rozha)
const anek = Anek_Latin({ subsets: ['latin'], variable: '--f-anek', axes: ['wdth'] });
const rozha = Rozha_One({
  subsets: ['latin'],
  weight: '400',
  variable: '--f-rozha',
  preload: false,
});
const baloo = Baloo_2({ subsets: ['latin'], variable: '--f-baloo', preload: false });

/** The look must never keep a page from opening */
const siteOrNull = (): Promise<PublicSiteDto | null> => findSite().catch(() => null);

/** The logo, or the café's initial on its colour */
function icon(site: PublicSiteDto): string {
  const { logo, theme } = site.content;
  if (logo) return siteImageSources(logo, site.mediaBase).src;
  const c = brandColors(theme.color, 'light');
  const initial = [...site.name][0]!.toUpperCase().replace(/[<>&]/g, '');
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${c.primary}"/><text x="32" y="45" font-family="sans-serif" font-weight="700" font-size="38" text-anchor="middle" fill="${c.primaryForeground}">${initial}</text></svg>`,
  )}`;
}

export async function generateMetadata(): Promise<Metadata> {
  const [site, origin] = await Promise.all([siteOrNull(), siteOrigin()]);
  if (!site) {
    return {
      metadataBase: new URL(origin),
      title: { default: 'BrewOps', template: '%s · BrewOps' },
      description: 'Order, billing and stock for cafés and small restaurants.',
    };
  }
  return {
    metadataBase: new URL(origin),
    title: { default: site.name, template: `%s | ${site.name.replaceAll('%', '')}` },
    icons: { icon: icon(site) },
    openGraph: { siteName: site.name, locale: 'en_IN', type: 'website' },
  };
}

export async function generateViewport(): Promise<Viewport> {
  const color = (await siteOrNull())?.content.theme.color ?? DEFAULT_BRAND_COLOR;
  return {
    themeColor: brandColors(color, 'light').primary,
    width: 'device-width',
    initialScale: 1,
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = (await siteOrNull())?.content.theme;
  return (
    <html
      lang="en-IN"
      className={cn(
        anek.variable,
        rozha.variable,
        baloo.variable,
        FONT_CLASS[theme?.font ?? 'modern'],
        theme?.mode === 'dark' && 'dark',
      )}
      // "auto" sets the dark class before the page is painted
      suppressHydrationWarning
    >
      <body className="min-h-dvh antialiased">
        {theme && <style dangerouslySetInnerHTML={{ __html: themeCss(theme) }} />}
        {theme?.mode === 'auto' && (
          <script
            dangerouslySetInnerHTML={{
              __html:
                "matchMedia('(prefers-color-scheme: dark)').matches&&document.documentElement.classList.add('dark')",
            }}
          />
        )}
        {children}
      </body>
    </html>
  );
}
