import { expect, test } from '@playwright/test';
import { CAFE, apiCall, openCounter, ownerSignIn } from './helpers';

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
  // The customer's pickup code: also on the receipt, with its QR
  await expect(page.getByTestId('done-code')).toHaveText(/^[A-HJKMNP-Z2-9]{4}$/);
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
  expect(billNumber).toMatch(/^[A-Z0-9]{1,3}[A-HJ-NP-Z][1-9]\/\d{4}\/\d{5}$/);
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
