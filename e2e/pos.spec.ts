import { expect, test, type Browser, type Page } from '@playwright/test';

const CAFE = 'http://demo.localhost:3001';
const OWNER_EMAIL = process.env.SEED_DEMO_OWNER_EMAIL ?? 'owner@demo.local';
const OWNER_PASSWORD = process.env.SEED_DEMO_OWNER_PASSWORD ?? 'LocalDev#2026';

/** Calls the API from the café page (same origin, so cookies such as the device cookie stick). */
async function apiCall<T>(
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

/** Signs the owner in through the API from this page; returns the access token. */
async function ownerToken(page: Page): Promise<string> {
  if (!page.url().startsWith(CAFE)) await page.goto(`${CAFE}/login`);
  const { accessToken } = await page.evaluate(
    async ([email, password]) =>
      (await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }).then((r) => r.json())) as { accessToken: string },
    [OWNER_EMAIL, OWNER_PASSWORD],
  );
  return accessToken;
}

async function ownerSignIn(page: Page) {
  await page.goto(`${CAFE}/login`);
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

interface Counter {
  run: string;
  latte: string;
  croissant: string;
  ids: { category: string; milk: string; latte: string; croissant: string };
  /** Removes the test menu (orders stay: bills are never deleted) */
  /** The owner's set-up token (still valid; used for checks and clean-up) */
  token: string;
  cleanUp: () => Promise<void>;
}

/**
 * A test menu (Latte with sizes and oat milk, Croissant), a cashier with a PIN, and this browser
 * registered as a register; then the cashier signs in with the PIN, opens the POS and a shift.
 */
async function openCounter(page: Page, browser: Browser, openingCash: string): Promise<Counter> {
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
  // This browser becomes a register; the owner's set-up session ends
  await apiCall(page, token, 'POST', '/devices', { outletId, name: `E2E register ${run}` });
  // The register is for the cashier: drop the owner's refresh cookie (the device cookie stays).
  // The token itself stays valid for checks and clean-up, so the owner signs in only once
  // (sign-in is rate limited).
  await page.context().clearCookies({ name: 'brewops_rt' });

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

/**
 * TC-E2E-02: a cashier signs in with a PIN on a registered register, opens a shift, sells a
 * Latte (M) with oat milk and a croissant for ₹500 cash (change shown), and the order appears
 * live on the kitchen display, which bumps it through to picked up. Then the shift is closed.
 */
test('cashier sells at the counter and the kitchen bumps the order', async ({ page, browser }) => {
  // The kitchen display is open on another screen (the owner)
  const kitchenContext = await browser.newContext();
  const kitchen = await kitchenContext.newPage();
  await ownerSignIn(kitchen);
  await kitchen.goto(`${CAFE}/kitchen`);
  await expect(kitchen.getByText('Live', { exact: true })).toBeVisible();

  const counter = await openCounter(page, browser, '1000');
  const { latte, croissant } = counter;

  await page.getByRole('button', { name: new RegExp(latte) }).click();
  const options = page.getByRole('dialog', { name: latte });
  await options.getByRole('button', { name: /^M · / }).click();
  await options.getByRole('button', { name: /Oat milk/ }).click();
  await options.getByRole('button', { name: /^Add · ₹210/ }).click();
  await page.getByRole('button', { name: new RegExp(croissant) }).click();

  const cartItems = page.getByRole('list', { name: 'Items' });
  await expect(cartItems).toContainText(`${latte} (M)`);
  await expect(cartItems).toContainText('+ Oat milk');
  await expect(cartItems).toContainText(croissant);
  // Prices include GST at the demo outlet: ₹210 + ₹100
  await expect(page.getByTestId('cart-total')).toHaveText('₹310.00');

  await page.getByTestId('charge').click();
  const payment = page.getByRole('dialog', { name: /Payment/ });
  await payment.getByRole('button', { name: '₹500.00' }).click();
  await expect(payment.getByTestId('change-due')).toHaveText('Change ₹190.00');
  await payment.getByTestId('take-payment').click();

  const done = page.getByTestId('order-done');
  await expect(done).toBeVisible();
  await expect(page.getByTestId('done-change')).toHaveText('Give change ₹190.00');
  const orderNumber = (await done.locator('p.text-3xl').innerText()).replace('#', '');

  // The ticket arrived on the kitchen display without a reload; bump it through
  const ticket = kitchen.getByTestId(`ticket-${orderNumber}`);
  await expect(ticket).toBeVisible({ timeout: 5000 });
  await expect(ticket).toContainText(`1 × ${latte} (M)`);
  await expect(ticket).toContainText('+ Oat milk');
  await ticket.getByRole('button', { name: 'Start' }).click();
  await expect(
    kitchen.getByRole('region', { name: 'Preparing' }).getByTestId(`ticket-${orderNumber}`),
  ).toBeVisible();
  await kitchen.getByTestId(`ticket-${orderNumber}`).getByRole('button', { name: 'Ready' }).click();
  await expect(
    kitchen.getByRole('region', { name: 'Ready' }).getByTestId(`ticket-${orderNumber}`),
  ).toBeVisible();
  await kitchen
    .getByTestId(`ticket-${orderNumber}`)
    .getByRole('button', { name: 'Picked up' })
    .click();
  await expect(kitchen.getByTestId(`ticket-${orderNumber}`)).toHaveCount(0);
  await kitchenContext.close();

  // Close the shift: ₹1,000 float + ₹310 cash sale expected
  await page.getByRole('button', { name: 'New order' }).click();
  await page.getByRole('button', { name: 'Close shift' }).click();
  await page.getByLabel('Cash counted ₹').fill('1310');
  await page
    .getByRole('dialog', { name: 'Close shift' })
    .getByRole('button', { name: 'Close shift' })
    .click();
  const report = page.getByTestId('shift-report');
  await expect(report).toContainText('Expected in drawer');
  await expect(report).toContainText('₹1,310.00');
  await expect(report).toContainText('Matches');

  await counter.cleanUp();
});

/**
 * TC-MENU-05 (POS part): sold out shows on the counter at once.
 * TC-OFF-01/02/03/05: with the network down the register keeps taking cash with its own bill
 * series, UPI/card are not offered, and the bill is sent exactly once when the network is back.
 */
test('the register shows sold out live and keeps billing cash offline', async ({
  page,
  browser,
}) => {
  const counter = await openCounter(page, browser, '500');
  const croissantTile = page.getByRole('button', { name: new RegExp(counter.croissant) });
  await expect(croissantTile).toBeEnabled();

  // The owner marks the croissant sold out on another screen
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await owner.goto(`${CAFE}/login`);
  const token = counter.token;
  const availability = (isAvailable: boolean) =>
    apiCall(owner, token, 'PUT', `/menu/items/${counter.ids.croissant}/availability`, {
      isAvailable,
    });
  await availability(false);
  await expect(croissantTile).toBeDisabled({ timeout: 3000 });
  await availability(true);
  await expect(croissantTile).toBeEnabled({ timeout: 3000 });

  // Network down
  await page.context().setOffline(true);
  await expect(page.getByText('Offline · cash only')).toBeVisible();
  await croissantTile.click();
  await page.getByTestId('charge').click();
  const payment = page.getByRole('dialog', { name: /Payment/ });
  await expect(payment.getByRole('radio', { name: 'Cash' })).toBeVisible();
  await expect(payment.getByRole('radio', { name: 'UPI' })).toHaveCount(0);
  await expect(payment.getByRole('radio', { name: 'Card' })).toHaveCount(0);
  await expect(payment.getByRole('button', { name: 'Pay later' })).toHaveCount(0);
  await payment.getByTestId('take-payment').click();

  await expect(page.getByRole('dialog', { name: 'Saved offline' })).toBeVisible();
  const billNumber = await page.getByTestId('order-done').locator('p.text-3xl').innerText();
  // The register's own series, e.g. MG1T3/2627/00001
  expect(billNumber).toMatch(/^[A-Z0-9]{1,3}[T-Z][1-9]\/\d{4}\/\d{5}$/);
  await page.getByRole('button', { name: 'New order' }).click();
  await expect(page.getByRole('button', { name: '1 bill to send' })).toBeVisible();

  // Network back: the bill is sent once
  await page.context().setOffline(false);
  await expect(page.getByText('1 offline bill sent')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: '1 bill to send' })).toHaveCount(0);

  const { outlets } = await apiCall<{ outlets: { id: string }[] }>(owner, token, 'GET', '/auth/me');
  const outletId = outlets[0]!.id;
  const found = await apiCall<{ id: string; offline: boolean; syncConflict: string | null }[]>(
    owner,
    token,
    'GET',
    `/orders?scope=all&q=${encodeURIComponent(billNumber)}`,
    undefined,
    outletId,
  );
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ offline: true, syncConflict: null });
  const detail = await apiCall<{ invoice: { number: string } }>(
    owner,
    token,
    'GET',
    `/orders/${found[0]!.id}`,
    undefined,
    outletId,
  );
  expect(detail.invoice.number).toBe(billNumber);

  await ownerContext.close();
  await counter.cleanUp();
});
