import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SaasInputError, normalizeEmail, assertPassword, type SaasDb } from './accounts';
import { enrollStudent, getOffering } from './courses';
import { SchoolError } from './school';
import { hashPassword } from './password';
import { startAccountSession } from './desk';

type Actor = { userId: string; orgId: string; role?: 'org_admin' | 'teacher' | 'student' };

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function inviteTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function assertStudentName(value: unknown): string {
  if (typeof value !== 'string') throw new SaasInputError('请填写学生姓名');
  const name = value.trim();
  if (!name || name.length > 60) throw new SaasInputError('请填写学生姓名');
  return name;
}

/**
 * U16-a: open a student account inside one teaching offering.
 *
 * The school, not the student, creates the account: no public sign-up, no
 * course-code shortcut. Membership and the active enrollment are written here
 * so that accepting the invite and gaining course access are the same act. Only
 * someone who manages the course can do this.
 */
export async function createStudentInvite(
  db: SaasDb,
  actor: Actor,
  input: { email: unknown; name: unknown; offeringId: unknown; source?: 'invite' | 'csv' },
): Promise<{ token: string; studentId: string; expiresAt: number }> {
  // getOffering checks that this actor manages the offering's course.
  const offeringId = typeof input.offeringId === 'string' ? input.offeringId : '';
  if (!offeringId) throw new SaasInputError('请选择教学班');
  await getOffering(db, actor, offeringId);

  const email = normalizeEmail(input.email);
  const name = assertStudentName(input.name);
  const existing = await db.query<{ id: string }>('SELECT id FROM saas_users WHERE email = $1', [
    email,
  ]);
  if (existing.rows[0]) throw new SchoolError('email-taken');

  const studentId = randomUUID();
  const token = randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + INVITE_TTL_MS;
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO saas_users (id, email, display_name, kind) VALUES ($1, $2, $3, 'student')`,
      [studentId, email, name],
    );
    await tx.query(
      `INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'student')
       ON CONFLICT (org_id, user_id) DO NOTHING`,
      [actor.orgId, studentId],
    );
    await tx.query(
      `INSERT INTO saas_student_invites
         (id, org_id, user_id, offering_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, to_timestamp($6), $7)`,
      [
        randomUUID(),
        actor.orgId,
        studentId,
        offeringId,
        inviteTokenHash(token),
        expiresAt / 1000,
        actor.userId,
      ],
    );
  });
  // Reuse the enrollment path so an invited student and a manually enrolled
  // student cannot get different access rules.
  await enrollStudent(db, actor, offeringId, {
    userId: studentId,
    source: input.source ?? 'invite',
  });
  return { token, studentId, expiresAt };
}

/**
 * Accept an invite: set the first password and start a session.
 *
 * An invite works once. Expired, spent and unknown tokens all fail the same
 * way so a caller cannot probe which tokens exist.
 */
export async function acceptStudentInvite(
  db: SaasDb,
  input: { token: unknown; password: unknown },
): Promise<{ token: string; userId: string; orgId: string }> {
  if (typeof input.token !== 'string' || !input.token.trim()) throw new SchoolError('not-found');
  const token = input.token.trim();
  const password = assertPassword(input.password);
  const passwordHash = await hashPassword(password);
  const accepted = await db.transaction(async (tx) => {
    const found = await tx.query<{ id: string; user_id: string; org_id: string }>(
      `SELECT id, user_id, org_id FROM saas_student_invites
        WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
        FOR UPDATE`,
      [inviteTokenHash(token)],
    );
    const invite = found.rows[0];
    if (!invite) throw new SchoolError('not-found');
    const user = await tx.query<{ password_hash: string | null }>(
      'SELECT password_hash FROM saas_users WHERE id = $1 FOR UPDATE',
      [invite.user_id],
    );
    // A real password already on the account means it is not a fresh invite;
    // do not let a link silently replace someone's credentials.
    if (user.rows[0]?.password_hash) throw new SchoolError('not-found');
    await tx.query('UPDATE saas_users SET password_hash = $2 WHERE id = $1', [
      invite.user_id,
      passwordHash,
    ]);
    await tx.query('UPDATE saas_student_invites SET accepted_at = now() WHERE id = $1', [
      invite.id,
    ]);
    return { userId: invite.user_id, orgId: invite.org_id };
  });
  const session = await startAccountSession(db, accepted.userId, accepted.orgId);
  return { token: session, userId: accepted.userId, orgId: accepted.orgId };
}

/** Take course access away immediately by closing the enrollment. */
export async function revokeStudentEnrollment(
  db: SaasDb,
  actor: Actor,
  offeringId: string,
  studentId: string,
): Promise<void> {
  await getOffering(db, actor, offeringId);
  const updated = await db.query<{ student_id: string }>(
    `UPDATE saas_enrollments SET status = 'dropped'
      WHERE offering_id = $1 AND student_id = $2 AND org_id = $3
      RETURNING student_id`,
    [offeringId, studentId, actor.orgId],
  );
  if (!updated.rows[0]) throw new SchoolError('not-found');
}
