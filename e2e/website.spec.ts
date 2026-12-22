import { expect, test, type APIRequestContext } from '@playwright/test';
import { CAFE, PHOTO, apiCall, ownerSignIn, ownerToken } from './helpers';

const SITE = 'http://demo.localhost:3000';
/** Without a browser: Node doesn't resolve *.localhost, so the café goes in the Host header */
const fetchFrom = (request: APIRequestContext, url: string) =>
  request.get(url.replace(/\/\/[^/]+/, '//localhost:3000'), {
    headers: { Host: new URL(url).host },
  });

/** TC-E2E-07: the editor's preview, publishing, and what visitors and search engines get */
test('owner edits the website and visitors see it', async ({ page, browser }) => {
  const title = `Good mornings ${Date.now().toString(36)}`;
  const token = await ownerToken(page);
  const before = await apiCall<{ version: number; content: object }>(page, token, 'GET', '/site');
  const restore = async () => {
    const { version } = await apiCall<{ version: number }>(page, token, 'GET', '/site');
    await apiCall(page, token, 'PUT', '/site', { version, content: before.content });
  };
  await ownerSignIn(page);
  try {
    await page.getByRole('link', { name: 'Website', exact: true }).click();
    const preview = page.frameLocator('iframe[title="Website preview"]');
    await expect(preview.getByRole('heading', { level: 1 })).toBeVisible();

    // Shown at once in the preview, but not to visitors
    await page.getByLabel('Headline', { exact: true }).fill(title);
    await page.getByLabel('Brand colour').fill('#ffe600');
    await expect(preview.getByRole('heading', { level: 1 })).toHaveText(title);
    const visitor = await browser.newPage({ viewport: { width: 360, height: 740 } });
    await visitor.goto(SITE);
    await expect(visitor.getByRole('heading', { level: 1 })).not.toHaveText(title);

    // A photo goes straight to storage, then shows in the preview
    await page
      .getByLabel('Main photo', { exact: true })
      .setInputFiles({ name: 'cafe.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await page.getByLabel('What Main photo shows').fill('Our counter in the morning');
    await expect(preview.getByAltText('Our counter in the morning')).toBeVisible();

    await page.getByText('Policies', { exact: true }).click();
    await page.getByRole('button', { name: /starting text for Refunds/ }).click();
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText('Published', { exact: true })).toBeVisible();

    await visitor.reload();
    await expect(visitor.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(visitor.getByAltText('Our counter in the morning')).toBeVisible();
    await visitor.getByRole('link', { name: 'Refunds and cancellations' }).click();
    await expect(visitor.getByRole('heading', { name: 'If we cancel' })).toBeVisible();
    await visitor.close();
  } finally {
    if (!page.url().startsWith(CAFE)) await page.goto(CAFE);
    await restore();
  }
});

/** TC-WEB-02 */
test('search engines and link previews get the café’s own details', async ({ page, request }) => {
  await page.goto(SITE);
  await expect(page).toHaveTitle(/.+/);
  await expect(page).not.toHaveTitle(/BrewOps/);
  const data = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent())!,
  ) as { '@graph': { '@type': string; address: object; hasMenu: string }[] };
  expect(data['@graph'][0]).toMatchObject({
    '@type': 'Restaurant',
    address: { addressCountry: 'IN' },
    hasMenu: `${SITE}/main`,
  });
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  expect(image).toMatch(/^http:\/\/demo\.localhost:3000\//);
  const picture = await fetchFrom(request, image!);
  expect(picture.headers()['content-type']).toMatch(/^image\/(png|jpeg)$/);
  expect(await (await fetchFrom(request, `${SITE}/sitemap.xml`)).text()).toContain(`${SITE}/main`);
  expect(await (await fetchFrom(request, `${SITE}/robots.txt`)).text()).toContain(
    `${SITE}/sitemap.xml`,
  );
  // The menu is in the page itself, before any script runs
  expect(await (await fetchFrom(request, `${SITE}/main`)).text()).toContain('Cappuccino');
  // Another address gets nothing of this café
  expect((await fetchFrom(request, 'http://nobody.localhost:3000/')).status()).toBe(404);
});

/** TC-WEB-03 */
test('website fits a 360 px phone with large enough tap targets', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  for (const path of ['/', '/main', '/track']) {
    await page.goto(SITE + path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const found = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      small: [...document.querySelectorAll('a, button, summary, input')]
        .map((el) => ({ text: el.textContent, height: el.getBoundingClientRect().height }))
        .filter((el) => el.height > 0 && el.height < 43.5),
    }));
    expect(found, path).toEqual({ overflow: 0, small: [] });
  }
  await page.close();
});
