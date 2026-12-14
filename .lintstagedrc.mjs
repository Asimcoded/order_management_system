// Runs on staged files before each commit (via Husky: lint-staged --relative --max-arg-length 4000).
// Plain string commands let lint-staged split long file lists into chunks, which keeps
// Windows under its command-line length limit even for very large commits.
export default {
  '*.{ts,tsx,js,mjs,cjs,json,css,md,yml,yaml}': 'prettier --write --ignore-unknown',
  'apps/api/**/*.ts': 'eslint --max-warnings=0',
  'packages/**/*.{ts,tsx}': 'eslint --max-warnings=0',
};
