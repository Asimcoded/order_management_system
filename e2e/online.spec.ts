import { expect, test, type Browser, type Page } from '@playwright/test';
import { CAFE, apiCall, openCounter, type Counter } from './helpers';

const WEBSITE = 'http://demo.localhost:3000';
const MAILPIT = 'http://localhost:8025';
const SIMULATOR = 'http://localhost:4010';

interface Order {
  id: string;
  number: number;
  status: string;
  paymentStatus: string;
  tableName: string | null;
  invoice: { number: string } | null;
}

/** A small phone (TC-WEB-03) */
async function newPhone(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  return context.newPage();
}
const randomPhone = () => `9${Math.floor(Math.random() * 1e9)}`.padEnd(10, '0');

/** Without an SMS provider, messages land in the local inbox */
async function smsCode(phone: string): Promise<string> {
  let code: string | undefined;
  await expect(async () => {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=to:91${phone}@sms.test`);
    const { messages } = (await res.json()) as { messages: { Snippet: string }[] };
    code = messages[0]?.Snippet.match(/^\d{6}/)?.[0];
    expect(code).toBeTruthy();
  }).toPass({ timeout: 10_000 });
  return code!;
}

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
}

/** The order behind the code on the customer's tracker page */
async function trackedOrder(phone: Page, counter: Page, token: string, outletId: string) {
  const code = await phone.getByTestId('tracker-code').innerText();
  const [ticket] = await apiCall<Order[]>(
    counter,
    token,
    'GET',
    `/orders?scope=today&q=${code}`,
    undefined,
    outletId,
  );
  return ticket!;
}

const fetchOrder = (page: Page, counter: Counter, id: string) =>
  apiCall<Order>(page, counter.token, 'GET', `/orders/${id}`, undefined, counter.outletId);

/**
 * TC-E2E-04: on a phone, a customer browses, signs in with an SMS code, pays and lands on the
 * tracker; the counter hears about it, accepts, and the invoice exists.
 */
test('a customer orders on the website and pays online', async ({ page, browser }) => {
  const counter = await openCounter(page, browser, '0');
  const phone = await newPhone(browser);
  const number = randomPhone();

  await phone.goto(`${WEBSITE}/order`);
  await expect(phone).toHaveURL(/\/main$/);
  await phone.getByRole('searchbox').fill(counter.run);
  await noSidewaysScroll(phone);
  await phone.getByRole('button', { name: new RegExp(counter.latte) }).click();
  const options = phone.getByRole('dialog', { name: counter.latte });
  await options.getByLabel(/^M/).check();
  await options.getByLabel(/Oat milk/).check();
  await options.getByLabel(/Note for the kitchen/).fill('Extra hot');
  await options.getByRole('button', { name: 'Add · ₹210.00' }).click();
  await phone.getByRole('button', { name: /View order · ₹210.00/ }).click();

  await expect(phone.getByTestId('order-total')).toHaveText('₹210.00');
  await phone.getByRole('button', { name: 'Sign in' }).click();
  const signIn = phone.getByRole('dialog');
  await signIn.getByLabel('Mobile number').fill(number);
  await signIn.getByLabel(/Keep my number/).check();
  await signIn.getByRole('button', { name: 'Text me a code' }).click();
  await signIn.getByLabel(/6-digit code/).fill(await smsCode(number));
  await signIn.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone.getByText(`+91${number}`)).toBeVisible();
  await phone.getByLabel('Name').fill('Asha');
  await noSidewaysScroll(phone);

  await phone.getByRole('button', { name: 'Pay ₹210.00' }).click();
  await phone.getByRole('button', { name: 'Pay (simulated)' }).click();
  await expect(phone).toHaveURL(/\/track\//);
  await expect(phone.getByTestId('tracker-status')).toHaveText('We’ve got your order');
  await noSidewaysScroll(phone);

  const order = await trackedOrder(phone, page, counter.token, counter.outletId);
  await page.getByTestId('new-online-orders').click();
  const row = page.getByTestId(`new-${order.number}`);
  await expect(row).toContainText('Paid online');
  await expect(row).toContainText(`1 × ${counter.latte} (M), Oat milk “Extra hot”`);
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(row).toBeHidden();
  const accepted = await fetchOrder(page, counter, order.id);
  expect(accepted).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'PAID' });
  expect(accepted.invoice?.number).toBeTruthy();

  // Order again from the account
  await phone.goto(`${WEBSITE}/account`);
  await phone.getByRole('button', { name: 'Order again' }).click();
  await expect(phone.getByTestId('order-total')).toHaveText('₹210.00');

  await phone.context().close();
  await counter.cleanUp();
});

/**
 * TC-E2E-05: from the table's QR code, pay at the counter. The first order is rejected (the
 * customer sees that), the second accepted and settled in cash.
 */
test('a guest orders from the table and pays at the counter', async ({ page, browser }) => {
  const counter = await openCounter(page, browser, '0');
  const table = await apiCall<{ id: string; name: string; url: string }>(
    page,
    counter.token,
    'POST',
    `/outlets/${counter.outletId}/tables`,
    { name: `T${counter.run.slice(-6)}` },
  );
  const phone = await newPhone(browser);
  const order = async () => {
    await phone.goto(table.url);
    await expect(phone.getByText(`Ordering for ${table.name}`)).toBeVisible();
    await phone.getByRole('searchbox').fill(counter.run);
    await phone.getByRole('button', { name: new RegExp(counter.croissant) }).click();
    await phone.getByRole('dialog').getByRole('button', { name: 'Add · ₹100.00' }).click();
    await phone.getByRole('button', { name: /View order/ }).click();
    await phone.getByLabel('Name').fill('Table guest');
    await phone.getByRole('button', { name: 'Place order · ₹100.00' }).click();
    await expect(phone.getByTestId('tracker-status')).toHaveText('We’ve got your order');
    return trackedOrder(phone, page, counter.token, counter.outletId);
  };
  const newOrder = async (number: number) => {
    const dialog = page.getByRole('dialog', { name: 'New online orders' });
    if (!(await dialog.isVisible())) await page.getByTestId('new-online-orders').click();
    return page.getByTestId(`new-${number}`);
  };

  const first = await order();
  const rejected = await newOrder(first.number);
  await expect(rejected).toContainText(table.name);
  await expect(rejected).toContainText('Pays at the counter');
  await rejected.getByRole('button', { name: 'Reject' }).click();
  await rejected.getByRole('button', { name: 'Item sold out' }).click();
  await rejected.getByRole('button', { name: 'Reject order' }).click();
  await expect(phone.getByTestId('tracker-status')).toHaveText('Order cancelled');

  const second = await order();
  await (await newOrder(second.number)).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByTestId(`new-${second.number}`)).toBeHidden();

  await page.goto(`${CAFE}/orders/${second.id}`);
  await page.getByRole('button', { name: 'Settle ₹100.00' }).click();
  await page.getByTestId('take-payment').click();
  await expect(page.getByText('Paid · Cash')).toBeVisible();
  const settled = await fetchOrder(page, counter, second.id);
  expect(settled).toMatchObject({ tableName: table.name, paymentStatus: 'PAID' });
  expect(settled.invoice?.number).toBeTruthy();

  await apiCall(page, counter.token, 'PATCH', `/tables/${table.id}`, { isActive: false });
  await phone.context().close();
  await counter.cleanUp();
});

/** TC-PAY-11: the QR closes by itself once it is paid, and the order is done. */
test('the counter takes a UPI QR payment', async ({ page, browser }) => {
  const counter = await openCounter(page, browser, '0');
  await page.getByRole('button', { name: new RegExp(counter.croissant) }).click();
  await page.getByTestId('charge').click();
  const payment = page.getByRole('dialog', { name: /Payment/ });
  await payment.getByRole('radio', { name: 'UPI QR' }).click();
  await payment.getByTestId('take-payment').click();
  const src = await page.getByTestId('upi-qr').getAttribute('src');
  const id = /(qr_\w+)\.svg$/.exec(src!)![1];
  const paid = await fetch(`${SIMULATOR}/sim/pay`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
  expect(paid.ok).toBe(true);
  await expect(page.getByTestId('order-done')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('done-code')).toBeVisible();
  await counter.cleanUp();
});

/** TC-WEB-04. The server refuses too (integration tests); here the outlet only looks closed. */
test('outside opening hours the menu can only be looked at', async ({ browser }) => {
  const phone = await newPhone(browser);
  await phone.goto(`${WEBSITE}/track`);
  const menu = (await phone.evaluate(async () =>
    (await fetch('/api/v1/public/outlets/main/menu')).json(),
  )) as { outlet: object };
  Object.assign(menu.outlet, { open: false, opensAt: 'tomorrow at 8:00 am' });
  await phone.route('**/api/v1/public/outlets/main/menu*', (route) =>
    route.fulfill({ json: menu }),
  );
  await phone.goto(`${WEBSITE}/main`);
  await expect(phone.getByText('Closed now. Opens tomorrow at 8:00 am.')).toBeVisible();
  await phone.getByRole('button', { name: /South Indian filter coffee/ }).click();
  await expect(phone.getByRole('dialog')).toBeVisible();
  await expect(phone.getByRole('button', { name: /^Add/ })).toHaveCount(0);
  await phone.context().close();
});
