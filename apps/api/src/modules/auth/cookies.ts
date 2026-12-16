import type { CookieOptions, Request, Response } from 'express';

/** Refresh token: httpOnly (no JavaScript access), Secure, SameSite=Strict, only sent to /auth. */
export const REFRESH_COOKIE = 'brewops_rt';
/** POS device secret: same protections, long-lived. */
export const DEVICE_COOKIE = 'brewops_device';
const AUTH_PATH = '/api/v1/auth';
const DEVICE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // browsers cap cookie lifetime at 400 days

function base(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'strict', path: AUTH_PATH };
}

export function setRefreshCookie(res: Response, token: string, expiresAt: Date, secure: boolean) {
  res.cookie(REFRESH_COOKIE, token, { ...base(secure), expires: expiresAt });
}

export function clearRefreshCookie(res: Response, secure: boolean) {
  res.clearCookie(REFRESH_COOKIE, base(secure));
}

export function setDeviceCookie(res: Response, token: string, secure: boolean) {
  res.cookie(DEVICE_COOKIE, token, { ...base(secure), maxAge: DEVICE_MAX_AGE_MS });
}

export function readCookie(req: Request, name: string): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}
