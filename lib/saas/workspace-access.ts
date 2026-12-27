import type { SaasSession } from '@/lib/saas/session-state';

/**
 * Why the teacher workspace can or cannot prepare a lesson for this session.
 *
 * A registered teacher or school admin who belongs to a school is allowed.
 * Loading, signed-out, student, and not-yet-in-a-school sessions never mount
 * the preparation form, even if a previous account left data on the page.
 */
export type PreparationAccess =
  | 'off'
  | 'loading'
  | 'signed-out'
  | 'student'
  | 'unjoined'
  | 'allowed';

export function resolvePreparationAccess(
  session: SaasSession | { status: 'loading' },
): PreparationAccess {
  if (session.status === 'off') return 'off';
  if (session.status === 'loading') return 'loading';
  if (session.status === 'signed-out') return 'signed-out';
  const { account } = session;
  if (account.role === 'student' || account.kind === 'student') return 'student';
  if (!account.orgId || !account.role) return 'unjoined';
  if (account.role === 'teacher' || account.role === 'org_admin') return 'allowed';
  return 'signed-out';
}

/** Server roles that may create or retry a school generation job. */
export function canPrepareLessonRole(role: string | null | undefined): boolean {
  return role === 'teacher' || role === 'org_admin';
}
