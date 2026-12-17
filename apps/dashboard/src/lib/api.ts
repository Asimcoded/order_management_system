/**
 * API client. The API is always called on the dashboard's own origin (/api/v1/...):
 * Caddy routes it in production and a Next.js rewrite does in development (next.config.ts).
 * That keeps the café (from the hostname) and cookies on one origin, with no CORS.
 *
 * Auth: the 15-minute access token lives only in memory (never in localStorage). The refresh
 * token is an httpOnly cookie the page can't read. On a 401 the client refreshes once and retries.
 */

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId?: string;
  details?: unknown;
}

export class ApiError extends Error {
  constructor(readonly body: ApiErrorBody) {
    super(Array.isArray(body.message) ? body.message.join('\n') : body.message);
    this.name = 'ApiError';
  }
  get status(): number {
    return this.body.statusCode;
  }
}

let accessToken: string | null = null;
let currentOutletId: string | null = null;
let refreshing: Promise<boolean> | null = null;
const expiredListeners = new Set<() => void>();

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

/** For the live-updates socket, which sends the token when it (re)connects. */
export function getAccessToken(): string | null {
  return accessToken;
}

export function setOutletHeader(outletId: string | null): void {
  currentOutletId = outletId;
}

/** Called when the session can't be renewed (signed out elsewhere, deactivated, expired). */
export function onSessionExpired(listener: () => void): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}

/**
 * Exchanges the refresh cookie for a new access token. Refresh tokens are single-use, so
 * refreshes are serialised: one at a time in this tab, and across tabs with a Web Lock
 * (a second tab then sends the cookie the first one just received).
 */
export function refreshSession(): Promise<boolean> {
  if (refreshing) return refreshing;
  const run = async () => {
    const res = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' });
    if (!res.ok) {
      accessToken = null;
      return false;
    }
    accessToken = ((await res.json()) as { accessToken: string }).accessToken;
    return true;
  };
  refreshing = (
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request('brewops-refresh', run).then((ok) => ok)
      : run()
  ).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Sends a request with the access token and outlet; on a 401 refreshes once and retries. */
async function send(path: string, init?: RequestInit, retry = true): Promise<Response> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body && typeof init.body === 'string'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(currentOutletId ? { 'X-Outlet-Id': currentOutletId } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 401 && retry && accessToken && !path.startsWith('/auth/')) {
    if (await refreshSession()) return send(path, init, false);
    expiredListeners.forEach((listener) => listener());
  }
  return res;
}

async function errorFrom(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  return new ApiError(
    body ?? {
      statusCode: res.status,
      error: res.statusText,
      message: res.status >= 500 ? 'Something went wrong. Please try again.' : res.statusText,
    },
  );
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await send(path, init);
  if (!res.ok) throw await errorFrom(res);
  return (res.status === 204 ? null : await res.json().catch(() => null)) as T;
}

/** A file from the API (e.g. a PDF), with the same sign-in handling as api(). */
export async function download(path: string): Promise<Blob> {
  const res = await send(path);
  if (!res.ok) throw await errorFrom(res);
  return res.blob();
}

export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const del = <T = void>(path: string) => api<T>(path, { method: 'DELETE' });

/** The request never reached the server (offline, DNS, server down). */
export function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

/** A readable message for any error thrown by the client. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
