import { expect, test } from '@playwright/test';

test.describe('smoke', () => {
  test('website home page renders', async ({ page }) => {
    await page.goto('http://localhost:3000/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Run your café');
  });

  test('dashboard reaches the API and shows the database and Redis as up', async ({ page }) => {
    await page.goto('http://localhost:3001/');
    await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
    const status = page.getByRole('list');
    await expect(status.getByText('Database')).toBeVisible();
    await expect(status.locator('.bg-success')).toHaveCount(2);
  });

  test('dashboard is installable (web app manifest)', async ({ request }) => {
    const res = await request.get('http://localhost:3001/manifest.webmanifest');
    expect(res.ok()).toBeTruthy();
    expect((await res.json()).display).toBe('standalone');
  });

  test('café is taken from the hostname, through the same-origin /api proxy', async ({ page }) => {
    // Browsers resolve *.localhost to this machine, like {slug}.yourapp.com in production.
    const res = await page.goto('http://demo.localhost:3001/api/v1/tenant');
    expect(res?.ok()).toBeTruthy();
    expect((await res!.json()).slug).toBe('demo');
  });

  test('API resolves the demo café from the dev X-Tenant header', async ({ request }) => {
    const res = await request.get('http://localhost:4000/api/v1/tenant', {
      headers: { 'X-Tenant': 'demo' },
    });
    expect(res.ok()).toBeTruthy();
    expect((await res.json()).slug).toBe('demo');
  });
});
