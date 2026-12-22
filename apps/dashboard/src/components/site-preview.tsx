'use client';

import type { SiteContent, SiteItemDto, SitePreviewMessage } from '@brewops/shared';
import { Button, cn } from '@brewops/ui';
import { useEffect, useRef, useState } from 'react';

/** Width of the page shown, scaled down to the room there is */
const WIDTHS = { phone: 390, computer: 1280 } as const;

/** The real website, with the content being edited sent into it */
export function SitePreview({
  siteUrl,
  content,
  featured,
}: {
  siteUrl: string;
  content: SiteContent;
  featured: SiteItemDto[] | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(0);
  const [device, setDevice] = useState<keyof typeof WIDTHS>('phone');
  const [size, setSize] = useState({ width: 0, height: 0 });
  const origin = new URL(siteUrl).origin;

  useEffect(() => {
    const onMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
      if (event.data?.type === 'brewops:site-preview-ready') setReady((n) => n + 1);
    };
    window.addEventListener('message', onMessage);
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setSize({ width, height });
    });
    observer.observe(box.current!);
    return () => {
      window.removeEventListener('message', onMessage);
      observer.disconnect();
    };
  }, [origin]);

  useEffect(() => {
    if (!ready) return;
    const message: SitePreviewMessage = { type: 'brewops:site-preview', content, featured };
    frame.current?.contentWindow?.postMessage(message, origin);
  }, [ready, content, featured, origin]);

  const width = WIDTHS[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex gap-2" role="group" aria-label="Preview size">
        {(['phone', 'computer'] as const).map((d) => (
          <Button
            key={d}
            size="sm"
            variant={d === device ? 'secondary' : 'ghost'}
            aria-pressed={d === device}
            onClick={() => setDevice(d)}
          >
            {d === 'phone' ? 'Phone' : 'Computer'}
          </Button>
        ))}
      </div>
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
        <iframe
          ref={frame}
          title="Website preview"
          src={`${siteUrl}/preview`}
          className={cn(
            'absolute top-0 left-1/2 origin-top border border-border bg-card',
            device === 'phone' ? 'rounded-3xl' : 'rounded-lg',
          )}
          style={{
            width,
            height: size.height / scale,
            transform: `translateX(-50%) scale(${scale})`,
          }}
        />
      </div>
    </div>
  );
}
