'use client';

import type { AuthTokenDto, HostContextDto, MeDto } from '@brewops/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  api,
  onSessionExpired,
  post,
  refreshSession,
  setAccessToken,
  setOutletHeader,
} from './api';

type Status = 'loading' | 'signedOut' | 'signedIn';

interface AuthState {
  host: HostContextDto | null;
  status: Status;
  me: MeDto | null;
  outletId: string | null;
  /** Set when the session ended on its own (expired, signed out elsewhere, deactivated) */
  notice: string | null;
  login(email: string, password: string): Promise<void>;
  pinLogin(userId: string, pin: string): Promise<void>;
  logout(): Promise<void>;
  logoutEverywhere(): Promise<void>;
  selectOutlet(outletId: string): Promise<void>;
  can(permission: string): boolean;
}

const AuthContext = createContext<AuthState | null>(null);
const OUTLET_KEY = 'brewops:outlet';

function pickOutlet(me: MeDto): string | null {
  if (me.lockedOutletId) return me.lockedOutletId;
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(OUTLET_KEY) : null;
  if (saved && me.outlets.some((o) => o.id === saved)) return saved;
  return me.outlets[0]?.id ?? null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [host, setHost] = useState<HostContextDto | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<MeDto | null>(null);
  const [outletId, setOutletId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Loads the user, then re-loads permissions for the chosen outlet (they depend on it). */
  const loadMe = useCallback(async (preferredOutlet?: string) => {
    setOutletHeader(null);
    let current = await api<MeDto>('/auth/me');
    const outlet = preferredOutlet ?? pickOutlet(current);
    if (outlet && !current.user.isPlatform) {
      setOutletHeader(outlet);
      current = await api<MeDto>('/auth/me');
    }
    setOutletId(current.user.isPlatform ? null : outlet);
    setMe(current);
    setStatus('signedIn');
  }, []);

  const signedOut = useCallback(
    (message: string | null) => {
      setAccessToken(null);
      setOutletHeader(null);
      setMe(null);
      setNotice(message);
      setStatus('signedOut');
      queryClient.clear();
    },
    [queryClient],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const context = await api<HostContextDto>('/context').catch(() => null);
      if (cancelled) return;
      setHost(context);
      if (context && context.hostKind !== 'root' && (await refreshSession())) {
        await loadMe().catch(() => signedOut(null));
      } else {
        setStatus('signedOut');
      }
    })();
    const unsubscribe = onSessionExpired(() =>
      signedOut('Your session has ended. Please sign in again.'),
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [loadMe, signedOut]);

  const value = useMemo<AuthState>(
    () => ({
      host,
      status,
      me,
      outletId,
      notice,
      async login(email, password) {
        const res = await post<AuthTokenDto>('/auth/login', { email, password });
        setAccessToken(res.accessToken);
        setNotice(null);
        await loadMe();
      },
      async pinLogin(userId, pin) {
        const res = await post<AuthTokenDto>('/auth/pin-login', { userId, pin });
        setAccessToken(res.accessToken);
        setNotice(null);
        await loadMe();
      },
      async logout() {
        await post('/auth/logout').catch(() => undefined);
        signedOut(null);
      },
      async logoutEverywhere() {
        await post('/auth/logout-all').catch(() => undefined);
        signedOut('You have been signed out on every device.');
      },
      async selectOutlet(id) {
        localStorage.setItem(OUTLET_KEY, id);
        await loadMe(id);
        await queryClient.invalidateQueries();
      },
      can(permission) {
        return !!me?.permissions.includes(permission);
      },
    }),
    [host, status, me, outletId, notice, loadMe, signedOut, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Renders children only when the signed-in user has the permission (TASKS P1-14). */
export function Can({
  permission,
  children,
  fallback = null,
}: {
  permission: string;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return useAuth().can(permission) ? children : fallback;
}
