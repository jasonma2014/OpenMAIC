import { lessonScope, visibleLesson } from './lesson-scope';
import { randomUUID } from 'node:crypto';
import { SaasInputError, type SaasDb, type SaasPrincipal } from './accounts';
import { SchoolError, type ClassGroup } from './school';
import type { DocumentAction, DocumentAccess } from '@/lib/persistence/document-access';

/** Re-check membership at the boundary; a stale session is not authority. */
export async function manageableClass(
  db: SaasDb,
  userId: string,
  orgId: string,
  classGroupId?: string,
): Promise<ClassGroup> {
  const result = await db.query<ClassGroup>(
    `SELECT g.id, g.org_id AS "orgId", g.name, g.admin_user_id AS "adminUserId"
     FROM saas_class_groups g JOIN saas_memberships m ON m.org_id = g.org_id AND m.user_id = $1
     WHERE g.org_id = $2 AND ($3::text IS NULL OR g.id = $3)
       AND (m.role = 'org_admin' OR (m.role = 'teacher' AND g.admin_user_id = $1))
     ORDER BY g.created_at, g.id LIMIT 1`,
    [userId, orgId, classGroupId ?? null],
  );
  if (!result.rows[0]) throw new SchoolError('forbidden');
  return result.rows[0];
}

export async function prepareLesson(
  db: SaasDb,
  input: {
    userId: string;
    orgId: string;
    classGroupId: unknown;
    title: unknown;
    grade?: unknown;
    subject?: unknown;
    /** U03: place the resource under an existing course/chapter/offering. */
    courseId?: unknown;
    chapterId?: unknown;
    offeringId?: unknown;
  },
) {
  if (typeof input.classGroupId !== 'string' || !input.classGroupId)
    throw new SaasInputError('请选择班级');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 200)
    throw new SaasInputError('请填写课程名（最多 200 字）');
  const grade = lessonCategory(input.grade);
  const subject = lessonCategory(input.subject);
  const group = await manageableClass(db, input.userId, input.orgId, input.classGroupId);
  const lesson = {
    stageId: randomUUID(),
    orgId: group.orgId,
    classGroupId: group.id,
    title: input.title.trim(),
    grade,
    subject,
    courseId: null as string | null,
    chapterId: null as string | null,
    offeringId: null as string | null,
  };

  const courseId = typeof input.courseId === 'string' ? input.courseId : null;
  if (courseId) {
    const course = await db.query<{ id: string }>(
      `SELECT c.id FROM saas_courses c
         JOIN saas_memberships m ON m.org_id = c.org_id AND m.user_id = $2
         LEFT JOIN saas_course_team t ON t.course_id = c.id AND t.user_id = $2
        WHERE c.id = $1 AND c.org_id = $3 AND m.role IN ('org_admin', 'teacher')
          AND (m.role = 'org_admin' OR t.role IN ('owner', 'teacher'))`,
      [courseId, input.userId, input.orgId],
    );
    if (!course.rows[0]) throw new SchoolError('forbidden');
    lesson.courseId = courseId;

    const chapterId = typeof input.chapterId === 'string' ? input.chapterId : null;
    if (chapterId) {
      const chapter = await db.query(
        'SELECT 1 FROM saas_course_chapters WHERE id = $1 AND course_id = $2',
        [chapterId, courseId],
      );
      if (!chapter.rows.length) throw new SchoolError('not-found');
      lesson.chapterId = chapterId;
    } else {
      const first = await db.query<{ id: string }>(
        'SELECT id FROM saas_course_chapters WHERE course_id = $1 ORDER BY order_index LIMIT 1',
        [courseId],
      );
      if (!first.rows[0]) throw new SchoolError('not-found');
      lesson.chapterId = first.rows[0].id;
    }

    const offeringId = typeof input.offeringId === 'string' ? input.offeringId : null;
    if (offeringId) {
      const offering = await db.query(
        'SELECT 1 FROM saas_offerings WHERE id = $1 AND course_id = $2 AND class_group_id = $3 AND org_id = $4',
        [offeringId, courseId, group.id, input.orgId],
      );
      if (!offering.rows.length) throw new SchoolError('not-found');
      lesson.offeringId = offeringId;
    }
  }

  await db.transaction(async (tx) => {
    if (!lesson.courseId) {
      const { createLegacyCourseStructure } = await import('./courses');
      const structure = await createLegacyCourseStructure(tx, {
        orgId: lesson.orgId,
        userId: input.userId,
        classGroupId: lesson.classGroupId,
        title: lesson.title,
        grade,
        subject,
      });
      lesson.courseId = structure.courseId;
      lesson.chapterId = structure.chapterId;
      lesson.offeringId = structure.offeringId;
    }
    await tx.query(
      `INSERT INTO saas_lessons
         (stage_id, org_id, class_group_id, title, created_by, grade, subject, course_id, chapter_id, offering_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        lesson.stageId,
        lesson.orgId,
        lesson.classGroupId,
        lesson.title,
        input.userId,
        grade,
        subject,
        lesson.courseId,
        lesson.chapterId,
        lesson.offeringId,
      ],
    );
  });
  return lesson;
}

/** School privacy and class write permissions supplement document ownership. */
export async function lessonDocumentAccess(
  db: SaasDb,
  actor: SaasPrincipal,
  action: DocumentAction,
  meta: { ownerId: string; isPublic: boolean } | null,
): Promise<DocumentAccess> {
  if (meta && meta.ownerId !== actor.orgId) return 'forbid';
  if (action.kind === 'read') {
    // An unplaced document has metadata but no course. Keep admin diagnostics
    // available, and recheck the membership even for previously issued links.
    if (actor.role === 'org_admin') {
      const admin = await db.query(
        "SELECT 1 FROM saas_memberships WHERE org_id=$1 AND user_id=$2 AND role='org_admin'",
        [actor.orgId, actor.userId],
      );
      return admin.rows.length ? 'allow' : 'forbid';
    }
    if (actor.role !== 'student') {
      const visible = await db.query(
        `SELECT 1 FROM saas_lessons l ${lessonScope}
        WHERE ${visibleLesson} AND l.stage_id=$3`,
        [actor.orgId, actor.userId, action.stageId],
      );
      return visible.rows.length ? 'allow' : 'forbid';
    }
    if (!meta?.isPublic) return 'forbid';
    // U03: a course with active enrollments is managed; a student must be
    // enrolled in one of its offerings. Legacy courses with no enrollments
    // keep the old organization-public behavior.
    const scope = await db.query<{ managed: boolean; enrolled: boolean }>(
      `SELECT
         EXISTS (SELECT 1 FROM saas_enrollments e JOIN saas_offerings o ON o.id = e.offering_id
                  WHERE o.course_id = l.course_id AND e.status = 'active') AS managed,
         EXISTS (SELECT 1 FROM saas_enrollments e JOIN saas_offerings o ON o.id = e.offering_id
                  WHERE o.course_id = l.course_id AND e.student_id = $2 AND e.status = 'active') AS enrolled
       FROM saas_lessons l WHERE l.stage_id = $1 AND l.org_id = $3`,
      [action.stageId, actor.userId, actor.orgId],
    );
    if (!scope.rows[0]) return 'forbid';
    if (scope.rows[0].managed && !scope.rows[0].enrolled) return 'forbid';
    return 'allow';
  }
  if (action.kind === 'list' || action.kind === 'unknown' || actor.role === 'student')
    return 'forbid';
  const result = await db.query<{ class_group_id: string; course_id: string | null }>(
    'SELECT class_group_id, course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
    [action.stageId, actor.orgId],
  );
  if (!result.rows[0]) return 'forbid';
  if (result.rows[0].course_id) {
    const team = await db.query<{ member_role: string; team_role: string | null }>(
      `SELECT m.role AS member_role, t.role AS team_role
         FROM saas_memberships m LEFT JOIN saas_course_team t ON t.course_id = $3 AND t.user_id = $2
        WHERE m.org_id = $1 AND m.user_id = $2 AND m.role IN ('org_admin', 'teacher')`,
      [actor.orgId, actor.userId, result.rows[0].course_id],
    );
    const row = team.rows[0];
    if (
      row?.member_role === 'org_admin' ||
      row?.team_role === 'owner' ||
      row?.team_role === 'teacher'
    )
      return 'allow';
    return 'forbid';
  }
  try {
    await manageableClass(db, actor.userId, actor.orgId, result.rows[0].class_group_id);
    return 'allow';
  } catch (error) {
    if (error instanceof SchoolError) return 'forbid';
    throw error;
  }
}

export function lessonCategory(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.trim().length > 40)
    throw new SaasInputError('年级和科目最多 40 字');
  return value.trim();
}
