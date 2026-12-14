import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Local development keeps one .env at the repository root.
const rootEnv = resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Migrations run as the schema owner, never as the RLS-restricted app role.
    // The fallback only lets `prisma generate` run where no database is configured (e.g. CI typecheck).
    url: process.env.MIGRATION_DATABASE_URL ?? 'postgresql://localhost:5433/brewops',
  },
});
