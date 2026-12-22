import { expect, test } from '@playwright/test';
import { CAFE, apiCall, openCounter, ownerSignIn } from './helpers';

/**
 * TC-E2E-06 / TC-STK-07, TC-STK-08: the owner adds an ingredient, a recipe and a count; a sale at
 * the counter uses the last of it, the item sells out by itself and comes back after a delivery.
 */
test('stock runs out with sales and the item sells out by itself', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const counter = await openCounter(page, browser, '0');
  const ingredient = `Milk ${counter.run}`;
  const tile = page.getByRole('button', { name: new RegExp(counter.croissant) });
  await expect(tile).toBeEnabled();

  const owner = await (await browser.newContext()).newPage();
  owner.on('dialog', (dialog) => void dialog.accept());
  await ownerSignIn(owner);

  // Ingredient: alert when 250 ml are left
  await owner.goto(`${CAFE}/stock/ingredients`);
  await owner.getByRole('button', { name: 'New ingredient' }).click();
  let dialog = owner.getByRole('dialog', { name: 'New ingredient' });
  await dialog.getByLabel('Name').fill(ingredient);
  await dialog.getByLabel('Measured by').selectOption({ label: 'Volume (l, ml)' });
  await dialog.getByLabel('Alert level', { exact: true }).fill('0.25');
  await dialog.getByRole('button', { name: 'Add ingredient' }).click();
  await expect(owner.getByRole('cell', { name: ingredient, exact: true })).toBeVisible();

  // Recipe: 200 ml
  await owner.getByRole('link', { name: 'Recipes' }).click();
  await owner.getByRole('button', { name: `Edit recipe of ${counter.croissant}` }).click();
  dialog = owner.getByRole('dialog', { name: `Recipe: ${counter.croissant}` });
  await dialog.getByLabel('Ingredient 1', { exact: true }).selectOption({ label: ingredient });
  await dialog.getByLabel('Ingredient 1 amount', { exact: true }).fill('200');
  await dialog.getByRole('button', { name: 'Save recipe' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(owner.getByText(`${ingredient} 200 ml`)).toBeVisible();

  // Count: 0.3 l, enough for one
  await owner.getByRole('link', { name: 'Stock count' }).click();
  await owner.getByLabel(`Counted ${ingredient}`, { exact: true }).fill('0.3');
  await owner.getByRole('button', { name: 'Save count (1)' }).click();
  await expect(owner.getByText('Count saved.')).toBeVisible();
  await expect(tile).toBeEnabled();

  // The owner watches the live stock while the counter sells one
  await owner.getByRole('link', { name: 'Live stock' }).click();
  const row = owner.getByRole('row', { name: new RegExp(ingredient) });
  await expect(row).toContainText('300 ml');
  await expect(owner.getByText('Live', { exact: true })).toBeVisible();
  await tile.click();
  await page.getByTestId('charge').click();
  await page
    .getByRole('dialog', { name: /Payment/ })
    .getByTestId('take-payment')
    .click();
  await expect(page.getByTestId('order-done')).toBeVisible();
  await page.getByRole('button', { name: 'New order' }).click();

  await expect(row).toContainText('100 ml');
  await expect(row).toContainText('Low');
  await expect(owner.getByTestId('low-stock')).toContainText(ingredient);
  await expect(tile).toBeDisabled({ timeout: 5000 });

  // Sold anyway: the owner's word wins, with a warning
  await owner.goto(`${CAFE}/menu`);
  await owner
    .getByRole('button', { name: new RegExp(`POS ${counter.run}`) })
    .first()
    .click();
  await expect(owner.getByText('Out of ingredients')).toBeVisible();
  await owner.getByRole('switch', { name: `${counter.croissant} available` }).click();
  await expect(owner.getByText('Sold although ingredients ran out')).toBeVisible();
  await expect(tile).toBeEnabled({ timeout: 5000 });
  await owner.getByRole('switch', { name: `${counter.croissant} available` }).click();
  await expect(tile).toBeDisabled({ timeout: 5000 });
  await owner.getByRole('switch', { name: `${counter.croissant} available` }).click();
  await expect(tile).toBeEnabled({ timeout: 5000 });

  // A delivery
  await owner.goto(`${CAFE}/stock`);
  await owner.getByRole('button', { name: `Stock in ${ingredient}` }).click();
  dialog = owner.getByRole('dialog', { name: `Stock in: ${ingredient}` });
  await dialog.getByLabel('Amount', { exact: true }).fill('2');
  await dialog.getByLabel('Total cost (₹)').fill('128');
  await dialog.getByRole('button', { name: 'Add to stock' }).click();
  await expect(row).toContainText('2.1 l');
  await expect(row).toContainText('OK');
  await expect(tile).toBeEnabled();

  // A purchase order: supplier, draft, sent, received in two parts (TC-STK-09)
  const supplier = `Dairy ${counter.run}`;
  await owner.getByRole('link', { name: 'Purchasing' }).click();
  await owner.getByRole('button', { name: 'New supplier' }).click();
  dialog = owner.getByRole('dialog', { name: 'New supplier' });
  await dialog.getByLabel('Name').fill(supplier);
  await dialog.getByLabel('Mobile number').fill('9822222222');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(dialog).toHaveCount(0);
  await owner.getByRole('button', { name: 'New purchase order' }).click();
  dialog = owner.getByRole('dialog', { name: 'New purchase order' });
  await dialog.getByLabel('Supplier', { exact: true }).selectOption({ label: supplier });
  await dialog.getByLabel('Ingredient 1', { exact: true }).selectOption({ label: ingredient });
  await dialog.getByLabel('Ingredient 1 amount unit').selectOption({ label: 'l' });
  await dialog.getByLabel('Ingredient 1 amount', { exact: true }).fill('10');
  await dialog.getByLabel('Ingredient 1 price').fill('64');
  await dialog.getByRole('button', { name: 'Save draft' }).click();
  dialog = owner.getByRole('dialog', { name: new RegExp(supplier) });
  await expect(dialog.getByText('₹640.00').first()).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Open in WhatsApp' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/919822222222\?text=/,
  );
  await dialog.getByRole('button', { name: 'Mark as sent' }).click();
  for (const [amount, status] of [
    ['4', 'Partly received'],
    ['6', 'Received'],
  ] as const) {
    await dialog.getByRole('button', { name: 'Receive goods' }).click();
    await dialog.getByLabel(`Arrived ${ingredient}`, { exact: true }).fill(amount);
    await dialog.getByRole('button', { name: 'Add to stock' }).click();
    await expect(dialog.getByText(status, { exact: true }).first()).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Close' }).click();
  await owner.getByRole('link', { name: 'Live stock' }).click();
  await expect(row).toContainText('12.1 l');

  // Phones: no page is wider than the screen
  await owner.setViewportSize({ width: 360, height: 740 });
  for (const path of [
    '',
    '/ingredients',
    '/recipes',
    '/purchasing',
    '/count',
    '/transfers',
    '/report',
  ]) {
    await owner.goto(`${CAFE}/stock${path}`);
    await expect(owner.getByRole('heading', { level: 1 })).toBeVisible();
    const extra = await owner.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
  }

  // Clean up
  const { token, ids, outletId } = counter;
  const call = (method: string, path: string, body?: unknown) =>
    apiCall<{ id: string; name: string }[]>(owner, token, method, path, body, outletId);
  await call('PUT', `/inventory/recipes/items/${ids.croissant}`, { lines: [] });
  const made = (await call('GET', '/inventory/ingredients')).find((i) => i.name === ingredient)!;
  await call('DELETE', `/inventory/ingredients/${made.id}`);
  const made2 = (await call('GET', '/inventory/suppliers')).find((s) => s.name === supplier)!;
  await call('DELETE', `/inventory/suppliers/${made2.id}`);
  await owner.context().close();
  await counter.cleanUp();
});
