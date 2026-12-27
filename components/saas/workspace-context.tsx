'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { DeskAccount } from '@/lib/saas/desk';
import { refreshSaasSession, useSaasSession } from '@/lib/saas/use-saas-session';
import { resolvePreparationAccess } from '@/lib/saas/workspace-access';

interface SchoolWorkspaceState {
  desk: DeskAccount | null;
  loading: boolean;
  error: string;
  reload: () => Promise<void>;
}

const SchoolWorkspaceContext = createContext<SchoolWorkspaceState | null>(null);

/**
 * Loads the school desk before requesting the personal summary. Sidebar counts,
 * recent lessons, and page content all read this same snapshot, so we never
 * issue duplicate first-screen requests or preload the full lesson library.
 */
export function SchoolWorkspaceProvider({ children }: { children: ReactNode }) {
  const session = useSaasSession();
  const access = resolvePreparationAccess(session);
  // Unjoined teachers still need the desk response for pending requests and
  // the join/create forms; students and signed-out visitors never fetch it.
  const active = access === 'allowed' || access === 'unjoined';
  const userId = session.status === 'signed-in' ? session.account.userId : null;
  const orgId = session.status === 'signed-in' ? session.account.orgId : null;
  const [desk, setDesk] = useState<DeskAccount | null>(null);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState('');

  const sequence = useRef(0);
  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    setError('');
    try {
      const response = await fetch('/api/saas/school', {
        credentials: 'include',
        cache: 'no-store',
      });
      if (request !== sequence.current) return;
      if (response.status === 401) {
        await refreshSaasSession();
        setDesk(null);
        return;
      }
      const body = (await response.json().catch(() => null)) as DeskAccount | null;
      if (request !== sequence.current) return;
      if (!response.ok || !body?.kind) throw new Error('读取学校信息失败，请刷新重试');
      setDesk(body);
      if (body.orgId && (body.role === 'teacher' || body.role === 'org_admin')) {
        void (async () => {
          const summary = await fetch('/api/saas/lessons?view=workspace', {
            cache: 'no-store',
          }).catch(() => null);
          if (summary?.ok) {
            const {
              recent,
              tasks,
              orgId: school,
              userId: person,
            } = await summary.json().catch(() => ({}));
            if (school !== body.orgId || person !== body.userId) return;
            if (Array.isArray(recent) && Array.isArray(tasks)) {
              setDesk((prev) =>
                request === sequence.current && prev === body ? { ...body, recent, tasks } : prev,
              );
            }
          }
        })();
      }
    } catch (err) {
      if (request !== sequence.current) return;
      setDesk(null);
      setError(err instanceof Error ? err.message : '读取学校信息失败，请刷新重试');
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    sequence.current++;
    setDesk(null);
    if (!active) {
      setLoading(false);
      setError('');
      return;
    }
    setLoading(true);
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && window.location.pathname === '/school/progress')
        void load();
    }, 20000);
    const restore = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', restore);
    return () => {
      invalidate();
      clearInterval(timer);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', restore);
    };
  }, [active, orgId, load, invalidate, userId]);

  const value = useMemo<SchoolWorkspaceState>(
    () => ({ desk, loading, error, reload: load }),
    [desk, loading, error, load],
  );
  return (
    <SchoolWorkspaceContext.Provider value={value}>{children}</SchoolWorkspaceContext.Provider>
  );
}

export function useSchoolWorkspace(): SchoolWorkspaceState {
  const context = useContext(SchoolWorkspaceContext);
  if (!context) throw new Error('useSchoolWorkspace must be used inside SchoolWorkspaceProvider');
  return context;
}
