import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

/**
 * Development convenience: load the repository-root .env if it exists.
 * In production the variables come from the container environment and no file is present.
 * Variables already set in the environment always win.
 */
for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(candidate)) {
    config({ path: candidate, quiet: true });
    break;
  }
}
