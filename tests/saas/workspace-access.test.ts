import { describe, expect, it } from 'vitest';

import { canPrepareLessonRole, resolvePreparationAccess } from '@/lib/saas/workspace-access';

const account = {
  userId: 'u1',
  email: 'teacher@school.test',
  orgId: 'org-1',
  orgName: '第一中学',
  role: 'teacher' as const,
  balanceMilliYuan: 10_000,
  kind: 'teacher' as const,
};

describe('teacher workspace access', () => {
  it('never allows loading or signed-out sessions to see the preparation form', () => {
    expect(resolvePreparationAccess({ status: 'loading' })).toBe('loading');
    expect(resolvePreparationAccess({ status: 'signed-out' })).toBe('signed-out');
    expect(resolvePreparationAccess({ status: 'off' })).toBe('off');
  });

  it('allows only teachers and admins who belong to a school', () => {
    expect(
      resolvePreparationAccess({ status: 'signed-in', account: { ...account } }),
    ).toBe('allowed');
    expect(
      resolvePreparationAccess({
        status: 'signed-in',
        account: { ...account, role: 'org_admin' },
      }),
    ).toBe('allowed');
    expect(
      resolvePreparationAccess({
        status: 'signed-in',
        account: { ...account, role: 'student', kind: 'student' },
      }),
    ).toBe('student');
    expect(
      resolvePreparationAccess({
        status: 'signed-in',
        account: { ...account, orgId: null, role: null, orgName: '' },
      }),
    ).toBe('unjoined');
  });

  it('matches server-side generate roles', () => {
    expect(canPrepareLessonRole('teacher')).toBe(true);
    expect(canPrepareLessonRole('org_admin')).toBe(true);
    expect(canPrepareLessonRole('student')).toBe(false);
    expect(canPrepareLessonRole(null)).toBe(false);
  });
});
