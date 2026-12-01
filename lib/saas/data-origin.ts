import type { SaasDb } from './accounts';
import { SchoolError } from './school';
import { recordAuditEvent } from './audit';

/**
 * U16-b: which population a learning record comes from.
 *
 * Only `formal` data may reach scores, mastery or any report a school could
 * quote. A teacher preview and a school's test seat are both real answers, but
 * neither is evidence about students.
 */
export const DATA_ORIGINS = ['formal', 'teacher_preview', 'test_student'] as const;
export type DataOrigin = (typeof DATA_ORIGINS)[number];

export type ResultActor = {
  userId: string;
  orgId: string;
  role?: 'org_admin' | 'teacher' | 'student';
};

/** Teacher previews are stored as preview data rather than formal results. */
export function isPreviewOrigin(origin: DataOrigin): boolean {
  return origin !== 'formal';
}

/**
 * Resolve the data origin for an actor before writing attendance or answers.
 *
 * Teachers and administrators always preview. An enrolled student is formal
 * unless an administrator marked the membership as a test seat.
 */
export async function resolveDataOrigin(db: SaasDb, actor: ResultActor): Promise<DataOrigin> {
  if (actor.role !== undefined && actor.role !== 'student') return 'teacher_preview';
  const seat = await db.query<{ is_test: boolean }>(
    'SELECT is_test FROM saas_memberships WHERE org_id = $1 AND user_id = $2',
    [actor.orgId, actor.userId],
  );
  return seat.rows[0]?.is_test ? 'test_student' : 'formal';
}

/**
 * Mark a student membership as a test seat, or clear the mark.
 *
 * Only an organization administrator may do this, and only for a student in
 * their own organization. Records already written keep their origin: changing
 * a seat later must not rewrite history into formal data.
 */
export async function setTestSeat(
  db: SaasDb,
  actor: ResultActor,
  targetUserId: string,
  isTest: boolean,
): Promise<void> {
  if (typeof isTest !== 'boolean') throw new SchoolError('forbidden');
  // Trust the stored membership, not the caller's claim about its role.
  const admin = await db.query<{ role: string }>(
    'SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2',
    [actor.orgId, actor.userId],
  );
  if (admin.rows[0]?.role !== 'org_admin') throw new SchoolError('forbidden');
  const updated = await db.query<{ user_id: string }>(
    `UPDATE saas_memberships SET is_test = $3
      WHERE org_id = $1 AND user_id = $2 AND role = 'student'
      RETURNING user_id`,
    [actor.orgId, targetUserId, isTest],
  );
  if (!updated.rows[0]) throw new SchoolError('not-found');
  // U16-e: changing whether a seat counts as a real student is a decision
  // about their data, so it is audited like a mark change.
  await recordAuditEvent(db, {
    orgId: actor.orgId,
    actorId: actor.userId,
    action: 'seat.set',
    targetId: targetUserId,
    detail: { isTest },
  });
}
