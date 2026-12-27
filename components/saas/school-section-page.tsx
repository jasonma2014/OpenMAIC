'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { BrandLockup } from '@/components/brand/brand-lockup';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/hooks/use-i18n';
import { signOutSaas, useSaasSession } from '@/lib/saas/use-saas-session';
import { resolvePreparationAccess } from '@/lib/saas/workspace-access';
import type { WorkspaceView } from '@/lib/saas/workspace-view';
import { SchoolDesk } from './school-desk';
import { UnjoinedPanel } from './teacher-home';
import { SchoolWorkspaceProvider } from './workspace-context';
import { WorkspaceShell } from './workspace-shell';

export function SchoolSectionPage({ section }: { section: WorkspaceView }) {
  const { t } = useI18n();
  const router = useRouter();
  const session = useSaasSession();
  const access = resolvePreparationAccess(session);

  if (access === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 dark:bg-slate-950">
        <p role="status" className="text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      </div>
    );
  }

  if (access === 'signed-out' || access === 'off') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-border/60 bg-background p-6 text-center shadow-sm">
          <div className="mb-5 flex justify-center">
            <BrandLockup size="header" />
          </div>
          <h1 className="text-xl font-semibold">{t('teacherWorkspace.signInToContinue')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('teacherWorkspace.signInToContinueHint')}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href="/login">{t('saas.loginTitle')}</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/register/teacher">{t('teacherWorkspace.registerTeacher')}</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (access === 'student') {
    return (
      <div className="min-h-dvh bg-slate-50 dark:bg-slate-950">
        <header className="flex items-center justify-between border-b border-border/70 bg-background px-4 py-3 sm:px-8">
          <BrandLockup size="rail" />
          {session.status === 'signed-in' ? (
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                void signOutSaas().then(() => router.push('/login'));
              }}
            >
              {t('teacherWorkspace.signOut')}
            </button>
          ) : null}
        </header>
        <main className="mx-auto max-w-xl p-6 text-center">
          <p role="alert" className="py-16 text-muted-foreground">
            你没有此页面的管理权限
          </p>
          <Link href="/" className="text-sm text-primary underline">
            {t('saas.backToStudentHome')}
          </Link>
        </main>
      </div>
    );
  }

  if (access === 'unjoined' && section !== 'settings') {
    return (
      <SchoolWorkspaceProvider>
        <WorkspaceShell view={section}>
          <UnjoinedPanel />
        </WorkspaceShell>
      </SchoolWorkspaceProvider>
    );
  }

  return (
    <SchoolWorkspaceProvider>
      <WorkspaceShell view={section}>
        <SchoolDesk view={section} />
      </WorkspaceShell>
    </SchoolWorkspaceProvider>
  );
}
