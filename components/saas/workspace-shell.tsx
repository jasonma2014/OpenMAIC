'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BookOpen,
  ChevronDown,
  Clock3,
  GraduationCap,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Network,
  Plus,
  Settings,
  Settings2,
  Sun,
  Users,
  Wallet,
  X,
} from 'lucide-react';

import { BrandLockup } from '@/components/brand/brand-lockup';
import { SettingsDialog } from '@/components/settings';
import { useI18n } from '@/lib/hooks/use-i18n';
import { useTheme } from '@/lib/hooks/use-theme';
import { supportedLocales } from '@/lib/i18n';
import { signOutSaas, useSaasSession } from '@/lib/saas/use-saas-session';
import type { GenerationJobStatus } from '@/lib/saas/workspace-status';
import { cn } from '@/lib/utils';
import type { WorkspaceView } from '@/lib/saas/workspace-view';
import { resolvePreparationAccess } from '@/lib/saas/workspace-access';
import { useUserProfileStore } from '@/lib/store/user-profile';
import { useSchoolWorkspace } from './workspace-context';

const VIEW_TITLE_KEYS: Record<WorkspaceView, string> = {
  home: 'teacherWorkspace.newLesson',
  progress: 'teacherWorkspace.progress',
  library: 'teacherWorkspace.library',
  classes: 'teacherWorkspace.classes',
  knowledge: 'teacherWorkspace.knowledge',
  members: 'teacherWorkspace.members',
  wallet: 'teacherWorkspace.wallet',
  settings: 'teacherWorkspace.settings',
};

function recentStatusKey(status: GenerationJobStatus): string | null {
  if (status === 'failed') return 'teacherWorkspace.taskFailed';
  if (status === 'queued' || status === 'running') return 'teacherWorkspace.taskGeneratingShort';
  return null;
}

export function WorkspaceShell({ view, children }: { view: WorkspaceView; children: ReactNode }) {
  const { t } = useI18n();
  const router = useRouter();
  const session = useSaasSession();
  const access = resolvePreparationAccess(session);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const pageTitle = t(VIEW_TITLE_KEYS[view]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    requestAnimationFrame(() => menuButtonRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, closeDrawer]);

  if (!session || session.status !== 'signed-in' || access === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 dark:bg-slate-950">
        <p role="status" className="text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      </div>
    );
  }

  const sidebar = (
    <SidebarContent
      view={view}
      onNavigate={drawerOpen ? closeDrawer : undefined}
      onOpenSettings={() => setSettingsOpen(true)}
      onSignOut={() => {
        void signOutSaas().then(() => router.push('/login'));
      }}
    />
  );

  return (
    <div className="flex min-h-dvh w-full bg-slate-50 text-foreground dark:bg-slate-950">
      <aside className="sticky top-0 hidden h-dvh w-[240px] shrink-0 border-r border-border/70 bg-background/95 lg:flex lg:flex-col">
        {sidebar}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border/70 bg-background/95 px-4 lg:hidden">
          <button
            ref={menuButtonRef}
            type="button"
            aria-label={t('teacherWorkspace.openMenu')}
            aria-expanded={drawerOpen}
            aria-controls="workspace-drawer"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Menu className="size-4" aria-hidden="true" />
          </button>
          <span className="truncate text-sm font-semibold">{pageTitle}</span>
        </header>
        <main className="min-w-0 flex-1">{children}</main>
      </div>

      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label={t('teacherWorkspace.closeMenu')}
            onClick={closeDrawer}
            className="absolute inset-0 bg-slate-950/45 backdrop-blur-[1px]"
          />
          <div
            id="workspace-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={t('teacherWorkspace.navigation')}
            className="absolute inset-y-0 left-0 flex w-[min(288px,86vw)] flex-col border-r border-border/70 bg-background shadow-2xl"
          >
            <button
              type="button"
              aria-label={t('teacherWorkspace.closeMenu')}
              onClick={closeDrawer}
              className="absolute right-2 top-2 z-10 inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
            {sidebar}
          </div>
        </div>
      ) : null}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}

function SidebarContent({
  view,
  onNavigate,
  onOpenSettings,
  onSignOut,
}: {
  view: WorkspaceView;
  onNavigate?: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  const session = useSaasSession();
  const { desk, loading } = useSchoolWorkspace();
  const profileNickname = useUserProfileStore((state) => state.nickname);
  const [accountOpen, setAccountOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!accountOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen]);

  if (!session || session.status !== 'signed-in') return null;
  const { account } = session;
  const displayName =
    account.name?.trim() ||
    profileNickname.trim() ||
    account.email.split('@')[0] ||
    t('profile.defaultTeacherNickname');
  const roleLabel = account.role ? t(`saas.role.${account.role}`) : t('saas.kind.teacher');
  const orgs = account.orgs ?? [];
  const orgName = desk?.orgName || account.orgName;
  const progressCount =
    desk?.generations.filter((job) => job.status === 'queued' || job.status === 'running').length ??
    0;
  const recent = desk?.generations.slice(0, 5) ?? [];
  const pendingCount = desk?.requests.length ?? 0;
  const canSeeTeaching = !!desk?.orgId && !!desk.role && desk.role !== 'student';
  const isAdmin = desk?.role === 'org_admin';
  const closeAfterNavigate = () => onNavigate?.();

  const navLinkClass = (active: boolean) =>
    cn(
      'flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
      active
        ? 'bg-primary text-primary-foreground shadow-sm'
        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
    );

  return (
    <>
      <div className="shrink-0 space-y-3 border-b border-border/70 px-4 pb-3 pt-4">
        <Link
          href="/"
          onClick={closeAfterNavigate}
          className="inline-flex rounded-md focus-visible:outline-2 focus-visible:outline-ring"
        >
          <BrandLockup size="rail" />
        </Link>
        <div className="space-y-1">
          {orgs.length > 1 ? (
            <select
              aria-label={t('saas.switchSchool')}
              value={account.orgId ?? ''}
              disabled={switching}
              onChange={async (event) => {
                setSwitching(true);
                setSwitchError('');
                try {
                  const response = await fetch('/api/saas/school', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ action: 'switch', orgId: event.target.value }),
                  });
                  const body = await response.json().catch(() => null);
                  if (!response.ok)
                    throw new Error(body?.error || t('teacherWorkspace.switchFailed'));
                  // A full reload drops the previous school's cached lists and quote.
                  window.location.assign('/');
                } catch (err) {
                  setSwitchError(
                    err instanceof Error ? err.message : t('teacherWorkspace.switchFailed'),
                  );
                  setSwitching(false);
                }
              }}
              className="w-full rounded-md border border-border/70 bg-background px-2 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring"
            >
              {orgs.map((org) => (
                <option key={org.orgId} value={org.orgId}>
                  {org.orgName}
                </option>
              ))}
            </select>
          ) : (
            <p className="truncate text-xs font-medium text-muted-foreground" title={orgName}>
              {orgName || t('teacherWorkspace.unjoinedTitle')}
            </p>
          )}
          {switchError ? (
            <p role="alert" className="text-[11px] text-destructive">
              {switchError}
            </p>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <nav aria-label={t('teacherWorkspace.schoolFunctions')} className="space-y-4">
          <div className="space-y-1">
            <NavLink
              href="/"
              active={view === 'home'}
              className={navLinkClass(view === 'home')}
              onClick={closeAfterNavigate}
            >
              <Plus className="size-4 shrink-0" aria-hidden="true" />
              <span>{t('teacherWorkspace.newLesson')}</span>
            </NavLink>
            <NavLink
              href="/school/progress"
              active={view === 'progress'}
              className={navLinkClass(view === 'progress')}
              onClick={closeAfterNavigate}
            >
              <Clock3 className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t('teacherWorkspace.progress')}</span>
              {progressCount > 0 ? (
                <span className="rounded-full bg-background/20 px-1.5 text-[11px] tabular-nums">
                  {progressCount}
                </span>
              ) : null}
            </NavLink>
            <NavLink
              href="/school/library"
              active={view === 'library'}
              className={navLinkClass(view === 'library')}
              onClick={closeAfterNavigate}
            >
              <BookOpen className="size-4 shrink-0" aria-hidden="true" />
              <span>{t('teacherWorkspace.library')}</span>
            </NavLink>
          </div>

          {recent.length > 0 ? (
            <div className="space-y-1 border-t border-border/60 pt-3">
              <p className="px-3 pb-1 text-[11px] font-medium text-muted-foreground/80">
                {t('teacherWorkspace.recent')}
              </p>
              {recent.map((job) => {
                const statusKey = recentStatusKey(job.status as GenerationJobStatus);
                const href =
                  job.status === 'succeeded'
                    ? `/classroom/${encodeURIComponent(job.stageId)}`
                    : `/generation/${encodeURIComponent(job.stageId)}`;
                return (
                  <Link
                    key={job.stageId}
                    href={href}
                    onClick={closeAfterNavigate}
                    title={job.title}
                    aria-label={job.title}
                    className="flex min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="min-w-0 flex-1 truncate">{job.title}</span>
                    {statusKey ? (
                      <span
                        className={cn(
                          'shrink-0 text-[11px]',
                          job.status === 'failed'
                            ? 'text-destructive'
                            : 'text-indigo-700 dark:text-indigo-300',
                        )}
                      >
                        {t(statusKey)}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </div>
          ) : null}

          {canSeeTeaching ? (
            <div className="space-y-1 border-t border-border/60 pt-3">
              <p className="px-3 pb-1 text-[11px] font-medium text-muted-foreground/80">
                {t('teacherWorkspace.teachingAndSchool')}
              </p>
              <NavLink
                href="/school/classes"
                active={view === 'classes'}
                className={navLinkClass(view === 'classes')}
                onClick={closeAfterNavigate}
              >
                <GraduationCap className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('teacherWorkspace.classes')}</span>
              </NavLink>
              <NavLink
                href="/school/knowledge"
                active={view === 'knowledge'}
                className={navLinkClass(view === 'knowledge')}
                onClick={closeAfterNavigate}
              >
                <Network className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('teacherWorkspace.knowledge')}</span>
              </NavLink>
              <NavLink
                href="/school/settings"
                active={view === 'settings'}
                className={navLinkClass(view === 'settings')}
                onClick={closeAfterNavigate}
              >
                <Settings2 className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('teacherWorkspace.settings')}</span>
              </NavLink>
            </div>
          ) : null}

          {isAdmin ? (
            <div className="space-y-1 border-t border-border/60 pt-3">
              <p className="px-3 pb-1 text-[11px] font-medium text-muted-foreground/80">
                {t('teacherWorkspace.admin')}
              </p>
              <NavLink
                href="/school/members"
                active={view === 'members'}
                className={navLinkClass(view === 'members')}
                onClick={closeAfterNavigate}
              >
                <Users className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t('teacherWorkspace.members')}</span>
                {pendingCount > 0 ? (
                  <span className="rounded-full bg-primary/15 px-1.5 text-[11px] text-primary tabular-nums">
                    {pendingCount}
                  </span>
                ) : null}
              </NavLink>
              <NavLink
                href="/school/wallet"
                active={view === 'wallet'}
                className={navLinkClass(view === 'wallet')}
                onClick={closeAfterNavigate}
              >
                <Wallet className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('teacherWorkspace.wallet')}</span>
              </NavLink>
            </div>
          ) : null}
        </nav>
        {loading && !desk ? (
          <p role="status" className="px-3 py-4 text-xs text-muted-foreground">
            {t('common.loading')}
          </p>
        ) : null}
      </div>

      <div ref={accountRef} className="relative shrink-0 border-t border-border/70 p-3">
        {accountOpen ? (
          <div
            aria-label={t('teacherWorkspace.accountMenu')}
            className="absolute bottom-[calc(100%-4px)] left-3 right-3 z-40 rounded-xl border border-border/70 bg-popover p-2 text-popover-foreground shadow-xl"
          >
            <div className="border-b border-border/60 px-2 pb-2">
              <p className="truncate text-xs font-semibold">{displayName}</p>
              <p className="truncate text-[11px] text-muted-foreground">{account.email}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setAccountOpen(false);
                onOpenSettings();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Settings className="size-3.5" aria-hidden="true" />
              {t('teacherWorkspace.personalSettings')}
            </button>
            <div className="mt-1 space-y-1.5 border-t border-border/60 px-2 py-2">
              <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>{t('teacherWorkspace.language')}</span>
                <select
                  aria-label={t('teacherWorkspace.language')}
                  value={locale}
                  onChange={(event) => setLocale(event.target.value as typeof locale)}
                  className="max-w-[130px] rounded border border-border/70 bg-background px-1.5 py-1 text-[11px] text-foreground"
                >
                  {supportedLocales.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>{t('teacherWorkspace.theme')}</span>
                <div
                  className="flex items-center gap-1"
                  role="group"
                  aria-label={t('teacherWorkspace.theme')}
                >
                  {(
                    [
                      ['light', Sun, t('settings.themeOptions.light')],
                      ['dark', Moon, t('settings.themeOptions.dark')],
                      ['system', Monitor, t('settings.themeOptions.system')],
                    ] as const
                  ).map(([value, Icon, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={label}
                      aria-pressed={theme === value}
                      title={label}
                      onClick={() => setTheme(value)}
                      className={cn(
                        'inline-flex size-7 items-center justify-center rounded-md border transition-colors',
                        theme === value
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border/70 hover:bg-muted',
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAccountOpen(false);
                onSignOut();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-destructive hover:bg-destructive/10 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <LogOut className="size-3.5" aria-hidden="true" />
              {t('teacherWorkspace.signOut')}
            </button>
          </div>
        ) : null}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={accountOpen}
          onClick={() => setAccountOpen((open) => !open)}
          className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {displayName.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{displayName}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{roleLabel}</span>
          </span>
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              accountOpen && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </button>
      </div>
    </>
  );
}

function NavLink({
  href,
  active,
  className,
  onClick,
  children,
}: {
  href: string;
  active: boolean;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={className}
    >
      {children}
    </Link>
  );
}
