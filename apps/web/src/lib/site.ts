import type { HostContextDto, PublicMenuDto, PublicSiteDto } from '@brewops/shared';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

/** Reads the API for the café on this address, from the server. Null when it doesn't exist. */
const read = cache(async <T>(path: string): Promise<T | null> => {
  const incoming = await headers();
  const res = await fetch(`${API}/api/v1${path}`, {
    headers: { 'X-Forwarded-Host': incoming.get('x-forwarded-host') ?? incoming.get('host') ?? '' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${path}: ${res.status}`);
  return (await res.json()) as T;
});

/** The café on this address; null on an address without one (the root site) */
export const findSite = () => read<PublicSiteDto>('/public/site');

export async function requireSite(): Promise<PublicSiteDto> {
  return (await findSite()) ?? notFound();
}

export const findMenu = (outlet: string) =>
  /^[a-z0-9-]{1,60}$/.test(outlet)
    ? read<PublicMenuDto>(`/public/outlets/${outlet}/menu?channel=ONLINE`)
    : Promise.resolve(null);

/** The address of the product itself, not of a café */
export const isRootAddress = async () =>
  (await read<HostContextDto>('/context'))?.hostKind === 'root';

/** "https://demo.example.com", as the visitor sees it */
export async function siteOrigin(): Promise<string> {
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host') ?? incoming.get('host') ?? 'localhost';
  const proto = incoming.get('x-forwarded-proto')?.split(',')[0] ?? 'http';
  return `${proto}://${host}`;
}
