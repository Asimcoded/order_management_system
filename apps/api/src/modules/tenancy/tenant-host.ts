import { RESERVED_SUBDOMAINS, isValidTenantSlug } from '@brewops/shared';

export type HostResolution =
  { kind: 'tenant'; slug: string } | { kind: 'platform' } | { kind: 'root' } | { kind: 'unknown' };

/**
 * Work out what a hostname refers to.
 *   demo.yourapp.com   → café "demo"
 *   admin.yourapp.com  → platform admin
 *   yourapp.com / www  → root (SaaS marketing site, no café)
 *   anything else      → unknown (custom domains arrive in Phase 10)
 *
 * The API is reached on the café's own host (Caddy routes {slug}.yourapp.com/api → api),
 * so the café always comes from the hostname, never from a client-supplied id.
 */
export function resolveHost(hostname: string, baseDomain: string): HostResolution {
  const host = hostname.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  const base = baseDomain.trim().toLowerCase();

  if (host === base || host === `www.${base}`) return { kind: 'root' };
  if (host === `admin.${base}`) return { kind: 'platform' };

  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return { kind: 'unknown' };

  const sub = host.slice(0, -suffix.length);
  if (sub.includes('.') || RESERVED_SUBDOMAINS.has(sub) || !isValidTenantSlug(sub)) {
    return { kind: 'unknown' };
  }
  return { kind: 'tenant', slug: sub };
}
