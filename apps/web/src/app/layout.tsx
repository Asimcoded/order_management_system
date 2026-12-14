import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'BrewOps', template: '%s · BrewOps' },
  description: 'Order, billing and stock for cafés and small restaurants.',
};

export const viewport: Viewport = {
  themeColor: '#5b3a24',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
