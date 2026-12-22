import { expect, test } from '@playwright/test';
import { CAFE, apiCall, ownerSignIn, ownerToken } from './helpers';

interface Order {
  id: string;
  pickupCode: string;
  trackUrl: string;
}

/**
 * TC-E2E-03, TC-TRK-05…08: a customer follows an order on their phone and the TV board shows its
 * code; the kitchen marks it ready while the board's network is down; the counter scans the QR
 * with a USB scanner and hands it over, and the code leaves the board.
 */
test('a customer tracks an order and collects it with the QR', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const item = `Cold brew ${run}`;

  // `page` is the counter, signed in as the owner; the TV takes that sign-in over
  await ownerSignIn(page);
  const token = await ownerToken(page);
  const me = await apiCall<{ outlets: { id: string; name: string }[] }>(
    page,
    token,
    'GET',
    '/auth/me',
  );
  const outlet = me.outlets[0]!;
  const call = <T>(method: string, path: string, body?: unknown) =>
    apiCall<T>(page, token, method, path, body, outlet.id);
  const taxes = await call<{ id: string }[]>('GET', '/menu/tax-classes');
  const category = await call<{ id: string }>('POST', '/menu/categories', { name: `Trk ${run}` });
  const menuItem = await call<{ id: string }>('POST', '/menu/items', {
    categoryId: category.id,
    name: item,
    pricePaise: 18000,
    taxClassId: taxes[0]!.id,
  });
  const order = await call<Order>('POST', '/orders', {
    type: 'DINE_IN',
    customerName: `Priya ${run}`,
    lines: [{ menuItemId: menuItem.id, quantity: 2 }],
  });

  // The TV: a tab of its own that keeps running
  const tv = await browser.newContext({ storageState: await page.context().storageState() });
  // The TV takes over this browser's sign-in, so the counter opens its pages after it
  const board = await tv.newPage();
  await board.goto(`${CAFE}/board`);
  const preparing = board.getByRole('region', { name: 'Preparing' });
  const ready = board.getByRole('region', { name: 'Ready' });
  await expect(preparing.getByText(order.pickupCode, { exact: true })).toBeVisible();
  await expect(board.getByText('Live', { exact: true })).toBeVisible();
  await expect(board.locator('body')).not.toContainText(run);

  // The customer types the code on their phone; no sign-in
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneContext.newPage();
  await phone.addInitScript(() => {
    (window as unknown as { buzzes: unknown[] }).buzzes = [];
    navigator.vibrate = (pattern) => {
      (window as unknown as { buzzes: unknown[] }).buzzes.push(pattern);
      return true;
    };
  });
  const website = new URL(order.trackUrl).origin;
  await phone.goto(`${website}/track`);
  await phone.getByLabel('Order code').fill(order.pickupCode.toLowerCase());
  await phone.getByRole('button', { name: 'Track order' }).click();
  const status = phone.getByTestId('tracker-status');
  await expect(status).toHaveText('We’ve got your order');
  await expect(phone.getByTestId('tracker-code')).toHaveText(order.pickupCode);
  await expect(phone.getByText(`2 items`)).toBeVisible();
  // No name and no items (TC-TRK-05)
  await expect(phone.locator('body')).not.toContainText(run);
  await phone.getByRole('button', { name: /Play a sound/ }).click();

  await call('POST', `/orders/${order.id}/transition`, { to: 'PREPARING' });
  await expect(status).toHaveText('Being prepared', { timeout: 1000 });

  // The TV loses its network, and the order becomes ready meanwhile
  await tv.setOffline(true);
  await expect(board.getByText('Reconnecting…')).toBeVisible({ timeout: 40_000 });
  await call('POST', `/orders/${order.id}/transition`, { to: 'READY' });
  await expect(status).toHaveText('Ready to collect', { timeout: 1000 });
  expect(await phone.evaluate(() => (window as unknown as { buzzes: unknown[] }).buzzes)).toEqual([
    [200, 100, 200],
  ]);
  await expect(preparing.getByText(order.pickupCode, { exact: true })).toBeVisible();
  await tv.setOffline(false);
  await expect(ready.getByText(order.pickupCode, { exact: true })).toBeVisible({ timeout: 15_000 });

  // The counter scans the receipt's QR: a USB scanner types the link, with nothing focused
  const counter = await tv.newPage();
  await counter.goto(`${CAFE}/pickup`);
  await expect(counter.getByLabel('Pickup code')).toBeVisible();
  await counter.getByRole('heading', { name: 'Pickup' }).click();
  await expect(counter.getByLabel('Pickup code')).not.toBeFocused();
  await counter.keyboard.type(order.trackUrl);
  await counter.keyboard.press('Enter');
  const result = counter.getByTestId('pickup-result');
  await expect(result).toContainText(order.pickupCode);
  await expect(result).toContainText(`2 × ${item}`);
  await result.getByRole('button', { name: 'Hand over' }).click();
  await expect(counter.getByTestId('handed-over')).toContainText(order.pickupCode);

  await expect(board.getByText(order.pickupCode, { exact: true })).toHaveCount(0);
  await expect(status).toHaveText('Collected');

  // The same code again (TC-TRK-09)
  await counter.getByLabel('Pickup code').fill(order.pickupCode);
  await counter.keyboard.press('Enter');
  await expect(counter.getByText(/^Already collected at .* by /)).toBeVisible();

  await phoneContext.close();
  await tv.close();
  await call('DELETE', `/menu/items/${menuItem.id}`);
  await call('DELETE', `/menu/categories/${category.id}`);
});
