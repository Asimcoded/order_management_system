import { useEffect, useState } from 'react';

/** Calls the API on the café's own address (a rewrite in development, Caddy in production). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: { code?: string; totalPaise?: number },
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1/public${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'You seem to be offline. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as
    (T & { message?: string | string[]; details?: ApiError['details'] }) | null;
  if (!res.ok || !body) {
    const message = Array.isArray(body?.message) ? body.message.join('. ') : body?.message;
    throw new ApiError(
      res.status,
      // Server faults come with a clear text only when they are about payments (502/503)
      message && res.status !== 500 ? message : 'Something went wrong. Please try again.',
      body?.details,
    );
  }
  return body;
}

/** Loads something, and again every `everyMs` and when the page is looked at again. */
export function useApi<T>(path: string | null, everyMs?: number, initial?: T) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: ApiError }>(
    // What the server already put in the page
    initial === undefined ? { path: null } : { path, data: initial },
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    let live = true;
    const load = () =>
      api<T>(path).then(
        (data) => live && setState({ path, data }),
        // A failed refresh keeps what is on screen
        (error: ApiError) =>
          live && setState((s) => (s.path === path && s.data ? s : { path, error })),
      );
    void load();
    if (!everyMs) {
      return () => {
        live = false;
      };
    }
    const visible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = setInterval(visible, everyMs);
    document.addEventListener('visibilitychange', visible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [path, everyMs, attempt]);

  const current = state.path === path ? state : { path };
  return {
    data: current.data,
    error: current.error,
    reload: () => setAttempt((n) => n + 1),
    setData: (data: T) => setState({ path, data }),
  };
}
