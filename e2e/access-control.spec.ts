import { expect, test } from '@playwright/test';

const CAFE = 'http://demo.localhost:3001';
const OWNER_EMAIL = process.env.SEED_DEMO_OWNER_EMAIL ?? 'owner@demo.local';
const OWNER_PASSWORD = process.env.SEED_DEMO_OWNER_PASSWORD ?? 'LocalDev#2026';

/**
 * TC-E2E-01: the owner creates a kitchen role and a person with it; that person signs in
 * (PIN pad on a registered POS) and sees only the Kitchen screen; other URLs say "No access".
 */
test('owner creates a kitchen role and user who only sees the kitchen', async ({ page }) => {
  const run = Date.now().toString(36);
  const roleName = `Kitchen crew ${run}`;
  const userName = `Cook ${run}`;

  // Owner signs in
  await page.goto(`${CAFE}/login`);
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/home$/);

  // This browser becomes the outlet's POS
  await page.getByRole('link', { name: 'POS devices' }).click();
  await page.getByLabel('Name').fill(`E2E tablet ${run}`);
  await page.getByRole('button', { name: 'Register this browser' }).click();
  await expect(page.getByText('This browser is now a POS')).toBeVisible();

  // New role with the kitchen permissions
  await page.goto(`${CAFE}/roles/new`);
  await page.getByLabel('Name').fill(roleName);
  await page.getByLabel('Select all kitchen').check();
  await page.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByRole('heading', { name: roleName })).toBeVisible();

  // New person with that role and a PIN
  await page.goto(`${CAFE}/users/new`);
  await page.getByLabel('Name').fill(userName);
  await page.getByLabel('POS PIN (4–6 digits)').fill('1357');
  await page.getByLabel('Role', { exact: true }).selectOption({ label: roleName });
  await page.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByRole('heading', { name: userName })).toBeVisible();

  // Owner signs out; the cook signs in on the PIN pad
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: /PIN pad/ }).click();
  await page.getByRole('button', { name: userName }).click();
  for (const digit of '1357') await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/kitchen$/);
  // The kitchen display is full screen (no sidebar)
  await expect(page.getByRole('heading', { name: 'Kitchen' })).toBeVisible();

  for (const path of ['/users', '/roles', '/settings/outlets', '/home']) {
    await page.goto(`${CAFE}${path}`);
    await expect(page.getByTestId('no-access')).toBeVisible();
  }
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link')).toHaveText(['Kitchen']);
});

test('platform admin signs in on the admin address and sees the cafés', async ({ page }) => {
  await page.goto('http://admin.localhost:3001/login');
  await page
    .getByLabel('Email')
    .fill(process.env.SEED_PLATFORM_ADMIN_EMAIL ?? 'admin@brewops.local');
  await page
    .getByLabel('Password')
    .fill(process.env.SEED_PLATFORM_ADMIN_PASSWORD ?? 'LocalDev#2026');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/platform\/cafes$/);
  await expect(page.getByText('Demo Café')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Permission catalog' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Kitchen' })).toHaveCount(0);
});
