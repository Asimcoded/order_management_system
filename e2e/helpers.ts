import type { Page } from '@playwright/test';

export const CAFE = 'http://demo.localhost:3001';
export const OWNER_EMAIL = process.env.SEED_DEMO_OWNER_EMAIL ?? 'owner@demo.local';
export const OWNER_PASSWORD = process.env.SEED_DEMO_OWNER_PASSWORD ?? 'LocalDev#2026';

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

/** Signs the owner in through the API from this page; returns the access token. */
export async function ownerToken(page: Page): Promise<string> {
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
