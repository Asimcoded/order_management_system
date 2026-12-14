/** Subdomains that can never belong to a café. */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set([
  'www',
  'api',
  'admin',
  'app',
  'dashboard',
  'platform',
  'static',
  'assets',
  'cdn',
  'mail',
  'status',
  'help',
  'support',
  'docs',
]);

/** Café slugs: 3–30 chars, lowercase letters, digits and single hyphens, not at the ends. */
export const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,29}$/;

export function isValidTenantSlug(slug: string): boolean {
  return TENANT_SLUG_PATTERN.test(slug) && !RESERVED_SUBDOMAINS.has(slug);
}
