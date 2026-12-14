/**
 * Minimal API client. The API is always called on the dashboard's own origin (/api/v1/...):
 * Caddy routes it in production and a Next.js rewrite does in development (next.config.ts).
 * That keeps the café (from the hostname) and cookies on one origin, with no CORS.
 */

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId?: string;
}

export class ApiError extends Error {
  constructor(readonly body: ApiErrorBody) {
    super(Array.isArray(body.message) ? body.message.join(', ') : body.message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    throw new ApiError(
      (body as ApiErrorBody | null) ?? {
        statusCode: res.status,
        error: res.statusText,
        message: res.statusText,
      },
    );
  }
  return body as T;
}
