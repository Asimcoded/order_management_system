import { expect, type Browser, type Page } from '@playwright/test';

export const CAFE = 'http://demo.localhost:3001';
export const OWNER_EMAIL = process.env.SEED_DEMO_OWNER_EMAIL ?? 'owner@demo.local';
export const OWNER_PASSWORD = process.env.SEED_DEMO_OWNER_PASSWORD ?? 'LocalDev#2026';

/** 64×48 brown JPEG */
export const PHOTO = Buffer.from(
  '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAwAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCaAmqAAAAAAAAAAAAAAAAAAAAAAD//2Q==',
  'base64',
);

/** Calls the API from the café page (same origin, so cookies such as the device cookie stick). */
export async function apiCall<T>(
  page: Page,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  outletId?: string,
): Promise<T> {
  return page.evaluate(
    async ({ token, method, path, body, outletId }) => {
      const res = await fetch(`/api/v1${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(outletId ? { 'X-Outlet-Id': outletId } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return res.status === 204 ? null : res.json();
    },
    { token, method, path, body, outletId },
  ) as Promise<T>;
}

/** The owner's token for set-up calls from this page (see global-setup.ts); not a session. */
export async function ownerToken(page: Page): Promise<string> {
  if (!page.url().startsWith(CAFE)) await page.goto(`${CAFE}/login`);
  return process.env.E2E_OWNER_TOKEN!;
}

export async function ownerSignIn(page: Page) {
  await page.goto(`${CAFE}/login`);
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

export interface Counter {
  run: string;
  latte: string;
  croissant: string;
  ids: { category: string; milk: string; latte: string; croissant: string };
  /** The owner's set-up token (still valid; used for checks and clean-up) */
  token: string;
  outletId: string;
  /** Removes the test menu (orders stay: bills are never deleted) */
  cleanUp: () => Promise<void>;
}

/**
 * A test menu (Latte with sizes and oat milk, Croissant), a cashier with a PIN, and this browser
 * registered as a register; then the cashier signs in with the PIN, opens the POS and a shift.
 */
export async function openCounter(
  page: Page,
  browser: Browser,
  openingCash: string,
): Promise<Counter> {
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const latte = `Latte ${run}`;
  const croissant = `Croissant ${run}`;
  const cashierName = `Cashier ${run}`;
  page.on('dialog', (dialog) => void dialog.accept());

  const token = await ownerToken(page);
  const me = await apiCall<{ outlets: { id: string }[] }>(page, token, 'GET', '/auth/me');
  const outletId = me.outlets[0]!.id;
  const taxes = await apiCall<{ id: string; rateBp: number }[]>(
    page,
    token,
    'GET',
    '/menu/tax-classes',
  );
  const gst = taxes.find((t) => t.rateBp === 500)!.id;
  const category = await apiCall<{ id: string }>(page, token, 'POST', '/menu/categories', {
    name: `POS ${run}`,
  });
  const milk = await apiCall<{ id: string }>(page, token, 'POST', '/menu/modifier-groups', {
    name: `Milk ${run}`,
    minSelect: 0,
    maxSelect: 1,
    modifiers: [{ name: 'Oat milk', pricePaise: 3000 }],
  });
  const latteItem = await apiCall<{ id: string }>(page, token, 'POST', '/menu/items', {
    categoryId: category.id,
    name: latte,
    pricePaise: 16000,
    taxClassId: gst,
    variants: [
      { name: 'S', priceDeltaPaise: 0 },
      { name: 'M', priceDeltaPaise: 2000 },
    ],
    modifierGroupIds: [milk.id],
  });
  const croissantItem = await apiCall<{ id: string }>(page, token, 'POST', '/menu/items', {
    categoryId: category.id,
    name: croissant,
    pricePaise: 10000,
    taxClassId: gst,
  });
  const roles = await apiCall<{ id: string; code: string | null }[]>(page, token, 'GET', '/roles');
  await apiCall(page, token, 'POST', '/users', {
    name: cashierName,
    pin: '2580',
    roles: [{ roleId: roles.find((r) => r.code === 'cashier')!.id, outletId: null }],
  });
  // This browser becomes a register
  await apiCall(page, token, 'POST', '/devices', { outletId, name: `E2E register ${run}` });

  await page.goto(`${CAFE}/pin`);
  await page.getByRole('button', { name: cashierName }).click();
  for (const digit of '2580') await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/pin'));
  await page.goto(`${CAFE}/pos`);
  await page.getByLabel('Opening cash ₹').fill(openingCash);
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByRole('searchbox', { name: 'Search the menu' }).fill(run);

  const ids = {
    category: category.id,
    milk: milk.id,
    latte: latteItem.id,
    croissant: croissantItem.id,
  };
  return {
    run,
    latte,
    croissant,
    ids,
    token,
    outletId,
    cleanUp: async () => {
      const context = await browser.newContext();
      const admin = await context.newPage();
      await admin.goto(`${CAFE}/login`);
      for (const id of [ids.latte, ids.croissant])
        await apiCall(admin, token, 'DELETE', `/menu/items/${id}`);
      await apiCall(admin, token, 'DELETE', `/menu/categories/${ids.category}`);
      await apiCall(admin, token, 'DELETE', `/menu/modifier-groups/${ids.milk}`);
      await context.close();
    },
  };
}
