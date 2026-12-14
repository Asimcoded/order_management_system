import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'BrewOps Dashboard', template: '%s · BrewOps' },
  description: 'Admin, POS and kitchen screens for your café.',
  applicationName: 'BrewOps',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#5b3a24',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="min-h-dvh antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
