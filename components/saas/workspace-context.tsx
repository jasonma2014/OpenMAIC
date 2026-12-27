'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
 * Loads `/api/saas/school` once for the teacher workspace. Sidebar counts,
 * recent lessons, and page content all read this same snapshot, so we never
 * issue duplicate first-screen requests or preload the full lesson library.
 */
export function SchoolWorkspaceProvider({ children }: { children: ReactNode }) {
  const session = useSaasSession();
  const access = resolvePreparationAccess(session);
  // Unjoined teachers still need the desk response for pending requests and
  // the join/create forms; students and signed-out visitors never fetch it.
  const active = access === 'allowed' || access === 'unjoined';
  const orgId = session.status === 'signed-in' ? session.account.orgId : null;
  const [desk, setDesk] = useState<DeskAccount | null>(null);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/saas/school', {
        credentials: 'include',
        cache: 'no-store',
      });
      if (response.status === 401) {
        await refreshSaasSession();
        setDesk(null);
        return;
      }
      const body = (await response.json().catch(() => null)) as DeskAccount | null;
      if (!response.ok || !body?.kind) throw new Error('读取学校信息失败，请刷新重试');
      setDesk(body);
    } catch (err) {
      setDesk(null);
      setError(err instanceof Error ? err.message : '读取学校信息失败，请刷新重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setDesk(null);
    if (!active) {
      setLoading(false);
      setError('');
      return;
    }
    setLoading(true);
    void load();
  }, [active, orgId, load]);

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
