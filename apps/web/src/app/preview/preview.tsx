'use client';

import type { PublicSiteDto, SitePreviewMessage } from '@brewops/shared';
import { siteContentSchema } from '@brewops/shared';
import { useEffect, useState } from 'react';
import { Landing } from '../../components/landing';
import { FONT_CLASS, themeVars } from '../../lib/theme';

export function Preview({ saved }: { saved: PublicSiteDto }) {
  const [site, setSite] = useState(saved);

  useEffect(() => {
    const onMessage = (event: MessageEvent<SitePreviewMessage>) => {
      // Only the café's own dashboard may put content on this page
      if (event.origin !== saved.editorOrigin || event.data?.type !== 'brewops:site-preview')
        return;
      const content = siteContentSchema.safeParse(event.data.content);
      if (!content.success) return;
      const { featured } = event.data;
      setSite((s) => ({ ...s, content: content.data, featured: featured ?? s.featured }));
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'brewops:site-preview-ready' }, saved.editorOrigin);
    return () => window.removeEventListener('message', onMessage);
  }, [saved.editorOrigin]);

  const { theme } = site.content;
  useEffect(() => {
    const root = document.documentElement;
    const dark =
      theme.mode === 'dark' ||
      (theme.mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.classList.toggle('dark', dark);
    root.classList.remove(...Object.values(FONT_CLASS));
    root.classList.add(FONT_CLASS[theme.font]);
    for (const [name, value] of Object.entries(themeVars(theme, dark ? 'dark' : 'light'))) {
      root.style.setProperty(name, value);
    }
  }, [theme]);

  return (
    // Links lead away from what is being edited
    <div
      onClickCapture={(e) => {
        if ((e.target as Element).closest('a')) e.preventDefault();
      }}
    >
      <Landing site={site} />
    </div>
  );
}
