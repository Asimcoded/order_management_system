import path from 'node:path';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';

const repoRoot = path.resolve(process.cwd(), '../..');
// One .env at the repository root for every app (local development).
loadEnvConfig(repoRoot);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Don't write AGENTS.md / upgrade notes into the app folder on `next dev`
  agentRules: false,
  experimental: { agentUpgrade: false },
  // @brewops/ui ships TypeScript source
  transpilePackages: ['@brewops/ui'],
  turbopack: { root: repoRoot },
  // Socket.IO's path ends with a slash (/api/socket.io/); Next would 308-redirect it away
  skipTrailingSlashRedirect: true,
  /**
   * The dashboard always calls the API on its own origin: /api/v1/...
   * In production Caddy sends /api to the API before requests reach Next.js.
   * In development this rewrite does the same, so the café is still taken from the hostname
   * (demo.localhost:3001 → X-Forwarded-Host) and no CORS is needed.
   */
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
    return [
      // Live updates (Socket.IO long-polling; its path keeps the trailing slash)
      { source: '/api/socket.io/', destination: `${api}/api/socket.io/` },
      { source: '/api/:path*', destination: `${api}/api/:path*` },
    ];
  },
};

export default nextConfig;
