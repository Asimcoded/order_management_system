import { expect, test } from '@playwright/test';

const CAFE = 'http://demo.localhost:3001';
const OWNER_EMAIL = process.env.SEED_DEMO_OWNER_EMAIL ?? 'owner@demo.local';
const OWNER_PASSWORD = process.env.SEED_DEMO_OWNER_PASSWORD ?? 'LocalDev#2026';
/** 64×48 brown JPEG */
const PHOTO = Buffer.from(
  '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAwAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCaAmqAAAAAAAAAAAAAAAAAAAAAAD//2Q==',
  'base64',
);

/**
 * Menu management end to end: category → item → photo (browser uploads straight to storage)
 * → sold out, which the public menu shows at once (TC-MENU-05). Cleans up after itself.
 */
test('owner builds a menu item with a photo and marks it sold out', async ({ page }) => {
  const run = Date.now().toString(36);
  const category = `E2E ${run}`;
  const item = `Test latte ${run}`;
  page.on('dialog', (dialog) => void dialog.accept());

  await page.goto(`${CAFE}/login`);
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/home$/);

  await page.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  await page.getByLabel('Category name').fill(category);
  await page.getByRole('button', { name: 'Add category' }).click();
  await page.getByRole('button', { name: new RegExp(`^${category}`) }).click();

  await page.getByRole('link', { name: 'New item' }).click();
  await page.getByLabel('Name', { exact: true }).fill(item);
  await page.getByLabel('Price (₹)').fill('150');
  await page.getByRole('button', { name: 'Add size' }).click();
  await page.getByLabel('Size 1 name').fill('Small');
  await page.getByRole('button', { name: 'Add size' }).click();
  await page.getByLabel('Size 2 name').fill('Medium');
  await page.getByLabel('Size 2 extra price').fill('30');
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page).toHaveURL(/\/menu\/items\/[0-9a-f-]{36}$/);

  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'latte.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
  await expect(page.getByRole('img', { name: item })).toBeVisible();

  await page.getByRole('link', { name: 'Items' }).click();
  await page.getByRole('button', { name: new RegExp(`^${category}`) }).click();
  await page.getByRole('switch', { name: `${item} available` }).click();
  await expect(page.getByText('Sold out')).toBeVisible();

  // Checked from the café page itself: Node can't resolve *.localhost on every OS, browsers can.
  const result = await page.evaluate(async (name) => {
    const menu = await fetch('/api/v1/public/outlets/main/menu').then((r) => r.json());
    const found = menu.categories
      .flatMap((c: { items: { name: string }[] }) => c.items)
      .find((i: { name: string }) => i.name === name);
    const photo = found?.image ? await fetch(found.image.thumb) : null;
    return { found, photoType: photo?.headers.get('content-type') };
  }, item);
  expect(result.found).toMatchObject({
    soldOut: true,
    pricePaise: 15000,
    variants: [{ pricePaise: 15000 }, { pricePaise: 18000 }],
  });
  expect(result.found.image.thumb).toMatch(/-thumb\.webp$/);
  expect(result.photoType).toBe('image/webp');

  // Clean up: archive the item, then its (now empty) category
  await page.getByRole('link', { name: new RegExp(item) }).click();
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(page).toHaveURL(/\/menu$/);
  await page.getByRole('button', { name: new RegExp(`^${category}`) }).click();
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: new RegExp(`^${category}`) })).toHaveCount(0);
});
