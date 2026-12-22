import { brandColors } from '@brewops/shared';
import { ImageResponse } from 'next/og';
import { findSite } from '../../lib/site';

/** Link preview for cafés without a cover photo: the name on the café's colour */
export async function GET() {
  const site = await findSite();
  if (!site) return new Response(null, { status: 404 });
  const { primary, primaryForeground } = brandColors(site.content.theme.color, 'light');
  const cities = [...new Set(site.outlets.map((o) => o.city))].slice(0, 3).join(', ');
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        padding: 80,
        background: primary,
        color: primaryForeground,
      }}
    >
      <div style={{ fontSize: site.name.length > 24 ? 84 : 128, lineHeight: 1 }}>{site.name}</div>
      <div style={{ fontSize: 44, marginTop: 28 }}>{cities}</div>
    </div>,
    { width: 1200, height: 630, headers: { 'Cache-Control': 'public, max-age=3600' } },
  );
}
