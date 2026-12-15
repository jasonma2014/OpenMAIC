import { randomUUID } from 'node:crypto';

import { SaasConflictError, SaasInputError, type SaasDb } from './accounts';
import { lessonCategory, manageableClass } from './lessons';
import { SchoolError } from './school';

type Actor = { userId: string; orgId: string };

export interface Course {
  id: string;
  orgId: string;
  title: string;
  grade: string;
  subject: string;
  departmentId: string | null;
  createdBy: string;
  status: 'draft' | 'active' | 'archived';
  role: 'owner' | 'teacher' | 'assistant' | 'org_admin';
  chapterCount: number;
  offeringCount: number;
  createdAt: number;
}

export interface CourseChapter {
  id: string;
  courseId: string;
  title: string;
  orderIndex: number;
}

export interface Offering {
  id: string;
  orgId: string;
  courseId: string;
  classGroupId: string;
  className: string;
  termId: string | null;
  status: 'planned' | 'active' | 'closed';
  enrolledCount: number;
  createdAt: number;
}

export interface Enrollment {
  offeringId: string;
  studentId: string;
  name: string;
  email: string | null;
  status: 'active' | 'dropped';
  createdAt: number;
}

function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new SaasInputError(`请填写${label}（最多 ${max} 字）`);
  return value.trim();
}

/**
 * Resolve a course the actor may manage. The organization admin may manage
 * every course; a teacher must be on the course team, and an assistant is
 * read-only for structure changes.
 */
export async function manageableCourse(
  db: SaasDb,
  actor: Actor,
  courseId: string,
): Promise<Course> {
  if (!courseId) throw new SaasInputError('请选择课程');
  const found = await db.query<{
    id: string;
    org_id: string;
    title: string;
    grade: string;
    subject: string;
    department_id: string | null;
    created_by: string;
    status: Course['status'];
    member_role: string;
    team_role: string | null;
    chapter_count: string | number;
    offering_count: string | number;
    created_at: Date;
  }>(
    `SELECT c.id, c.org_id, c.title, c.grade, c.subject, c.department_id, c.created_by,
            c.status, c.created_at, m.role AS member_role, t.role AS team_role,
            (SELECT count(*) FROM saas_course_chapters ch WHERE ch.course_id = c.id) AS chapter_count,
            (SELECT count(*) FROM saas_offerings o WHERE o.course_id = c.id) AS offering_count
       FROM saas_courses c
       JOIN saas_memberships m ON m.org_id = c.org_id AND m.user_id = $2
       LEFT JOIN saas_course_team t ON t.course_id = c.id AND t.user_id = $2
      WHERE c.id = $1 AND c.org_id = $3 AND m.role IN ('org_admin', 'teacher')`,
    [courseId, actor.userId, actor.orgId],
  );
  const row = found.rows[0];
  if (!row) throw new SchoolError('forbidden');
  const role =
    row.member_role === 'org_admin'
      ? 'org_admin'
      : row.team_role === 'owner' || row.team_role === 'teacher' || row.team_role === 'assistant'
        ? row.team_role
        : null;
  if (!role) throw new SchoolError('forbidden');
  return {
    id: row.id,
    orgId: row.org_id,
    title: row.title,
    grade: row.grade,
    subject: row.subject,
    departmentId: row.department_id,
    createdBy: row.created_by,
    status: row.status,
    role,
    chapterCount: Number(row.chapter_count),
    offeringCount: Number(row.offering_count),
    createdAt: new Date(row.created_at).getTime(),
  };
}

async function assertCourseEditor(db: SaasDb, actor: Actor, courseId: string): Promise<Course> {
  const course = await manageableCourse(db, actor, courseId);
  if (course.role === 'assistant') throw new SchoolError('forbidden');
  return course;
}

export async function createCourse(
  db: SaasDb,
  actor: Actor,
  input: {
    title: unknown;
    grade?: unknown;
    subject?: unknown;
    departmentId?: unknown;
    chapters?: unknown;
  },
) {
  const title = requiredText(input.title, '课程名', 200);
  const grade = lessonCategory(input.grade);
  const subject = lessonCategory(input.subject);
  const departmentId = input.departmentId === undefined ? null : input.departmentId;
  if (departmentId !== null && typeof departmentId !== 'string')
    throw new SaasInputError('请选择院系');

  const chapters = Array.isArray(input.chapters)
    ? input.chapters.map((chapter) => requiredText(chapter, '章节名', 200))
    : [];
  const chapterTitles = chapters.length > 0 ? chapters : ['课程内容'];

  return db.transaction(async (tx) => {
    const membership = await tx.query<{ role: string }>(
      `SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2 AND role IN ('org_admin', 'teacher')`,
      [actor.orgId, actor.userId],
    );
    if (!membership.rows[0]) throw new SchoolError('forbidden');
    if (departmentId) {
      const department = await tx.query(
        'SELECT 1 FROM saas_departments WHERE id = $1 AND org_id = $2',
        [departmentId, actor.orgId],
      );
      if (!department.rows.length) throw new SchoolError('not-found');
    }
    const id = randomUUID();
    await tx.query(
      `INSERT INTO saas_courses (id, org_id, title, grade, subject, department_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, actor.orgId, title, grade, subject, departmentId, actor.userId],
    );
    await tx.query(
      `INSERT INTO saas_course_team (course_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [id, actor.userId],
    );
    for (const [index, chapterTitle] of chapterTitles.entries()) {
      await tx.query(
        `INSERT INTO saas_course_chapters (id, course_id, title, order_index) VALUES ($1, $2, $3, $4)`,
        [randomUUID(), id, chapterTitle, index],
      );
    }
    return manageableCourse(tx, actor, id);
  });
}

export async function listCourses(db: SaasDb, actor: Actor): Promise<Course[]> {
  const found = await db.query<{ id: string }>(
    `SELECT c.id
       FROM saas_courses c
       JOIN saas_memberships m ON m.org_id = c.org_id AND m.user_id = $2
       LEFT JOIN saas_course_team t ON t.course_id = c.id AND t.user_id = $2
      WHERE c.org_id = $1 AND m.role IN ('org_admin', 'teacher')
        AND (m.role = 'org_admin' OR t.role IN ('owner', 'teacher', 'assistant'))
      ORDER BY c.created_at DESC, c.id`,
    [actor.orgId, actor.userId],
  );
  const courses: Course[] = [];
  for (const row of found.rows) courses.push(await manageableCourse(db, actor, row.id));
  return courses;
}

export async function addCourseChapter(
  db: SaasDb,
  actor: Actor,
  courseId: string,
  input: { title: unknown },
) {
  await assertCourseEditor(db, actor, courseId);
  const title = requiredText(input.title, '章节名', 200);
  const next = await db.query<{ next: number }>(
    'SELECT COALESCE(max(order_index) + 1, 0)::int AS next FROM saas_course_chapters WHERE course_id = $1',
    [courseId],
  );
  const id = randomUUID();
  await db.query(
    'INSERT INTO saas_course_chapters (id, course_id, title, order_index) VALUES ($1, $2, $3, $4)',
    [id, courseId, title, next.rows[0]?.next ?? 0],
  );
  return { id, courseId, title, orderIndex: next.rows[0]?.next ?? 0 } as CourseChapter;
}

export async function listCourseChapters(db: SaasDb, actor: Actor, courseId: string) {
  await manageableCourse(db, actor, courseId);
  const found = await db.query<{ id: string; course_id: string; title: string; order_index: number }>(
    'SELECT id, course_id, title, order_index FROM saas_course_chapters WHERE course_id = $1 ORDER BY order_index, id',
    [courseId],
  );
  return found.rows.map((row) => ({
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    orderIndex: row.order_index,
  })) as CourseChapter[];
}

export async function addCourseTeamMember(
  db: SaasDb,
  actor: Actor,
  courseId: string,
  input: { userId: unknown; role?: unknown },
) {
  await assertCourseEditor(db, actor, courseId);
  if (typeof input.userId !== 'string' || !input.userId) throw new SaasInputError('请选择成员');
  const role = input.role === undefined ? 'teacher' : input.role;
  if (role !== 'teacher' && role !== 'assistant') throw new SaasInputError('请选择团队角色');
  const member = await db.query<{ role: string }>(
    `SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2 AND role IN ('org_admin', 'teacher')`,
    [actor.orgId, input.userId],
  );
  if (!member.rows[0]) throw new SchoolError('not-found');
  await db.query(
    `INSERT INTO saas_course_team (course_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (course_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [courseId, input.userId, role],
  );
  return { courseId, userId: input.userId, role };
}

export async function createOffering(
  db: SaasDb,
  actor: Actor,
  input: { courseId: unknown; classGroupId: unknown; termId?: unknown },
) {
  if (typeof input.courseId !== 'string' || !input.courseId)
    throw new SaasInputError('请选择课程');
  if (typeof input.classGroupId !== 'string' || !input.classGroupId)
    throw new SaasInputError('请选择教学班');
  const termId = input.termId === undefined || input.termId === null || input.termId === '' ? null : input.termId;
  if (termId !== null && typeof termId !== 'string') throw new SaasInputError('请选择学期');
  await assertCourseEditor(db, actor, input.courseId);
  const group = await manageableClass(db, actor.userId, actor.orgId, input.classGroupId);
  if (termId) {
    const term = await db.query('SELECT 1 FROM saas_terms WHERE id = $1 AND org_id = $2', [
      termId,
      actor.orgId,
    ]);
    if (!term.rows.length) throw new SchoolError('not-found');
  }
  const id = randomUUID();
  try {
    await db.query(
      `INSERT INTO saas_offerings (id, org_id, course_id, class_group_id, term_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, actor.orgId, input.courseId, group.id, termId],
    );
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505')
      throw new SaasConflictError('这个教学班已经开过这门课');
    throw error;
  }
  return getOffering(db, actor, id);
}

export async function getOffering(db: SaasDb, actor: Actor, offeringId: string): Promise<Offering> {
  const found = await db.query<{
    id: string;
    org_id: string;
    course_id: string;
    class_group_id: string;
    class_name: string;
    term_id: string | null;
    status: Offering['status'];
    enrolled_count: string | number;
    created_at: Date;
    course_id_check: string;
  }>(
    `SELECT o.id, o.org_id, o.course_id, o.class_group_id, g.name AS class_name, o.term_id,
            o.status, o.created_at,
            (SELECT count(*) FROM saas_enrollments e WHERE e.offering_id = o.id AND e.status = 'active') AS enrolled_count,
            o.course_id AS course_id_check
       FROM saas_offerings o
       JOIN saas_class_groups g ON g.id = o.class_group_id
      WHERE o.id = $1 AND o.org_id = $2`,
    [offeringId, actor.orgId],
  );
  const row = found.rows[0];
  if (!row) throw new SchoolError('not-found');
  await manageableCourse(db, actor, row.course_id_check);
  return {
    id: row.id,
    orgId: row.org_id,
    courseId: row.course_id,
    classGroupId: row.class_group_id,
    className: row.class_name,
    termId: row.term_id,
    status: row.status,
    enrolledCount: Number(row.enrolled_count),
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function listOfferings(db: SaasDb, actor: Actor, courseId: string) {
  await manageableCourse(db, actor, courseId);
  const found = await db.query<{ id: string }>(
    'SELECT id FROM saas_offerings WHERE course_id = $1 AND org_id = $2 ORDER BY created_at, id',
    [courseId, actor.orgId],
  );
  const offerings: Offering[] = [];
  for (const row of found.rows) offerings.push(await getOffering(db, actor, row.id));
  return offerings;
}

export async function enrollStudent(
  db: SaasDb,
  actor: Actor,
  offeringId: string,
  input: {
    userId?: unknown;
    email?: unknown;
    source?: 'manual' | 'invite' | 'csv' | 'sis';
  },
) {
  const offering = await getOffering(db, actor, offeringId);
  const student = await db.query<{ id: string; org_id: string; role: string }>(
    `SELECT u.id, m.org_id, m.role
       FROM saas_users u
       JOIN saas_memberships m ON m.user_id = u.id AND m.org_id = $1
      WHERE (($2::text IS NOT NULL AND u.id = $2) OR ($3::text IS NOT NULL AND u.email = $3))
        AND m.role = 'student'`,
    [
      actor.orgId,
      typeof input.userId === 'string' ? input.userId : null,
      typeof input.email === 'string' ? input.email.trim().toLowerCase() : null,
    ],
  );
  const row = student.rows[0];
  if (!row) throw new SchoolError('not-found');
  await db.query(
    `INSERT INTO saas_enrollments (offering_id, student_id, org_id, enrollment_source) VALUES ($1, $2, $3, $4)
     ON CONFLICT (offering_id, student_id) DO UPDATE SET status = 'active',
       enrollment_source = EXCLUDED.enrollment_source,
       created_at = CASE WHEN saas_enrollments.status = 'dropped' THEN clock_timestamp()
                         ELSE saas_enrollments.created_at END`,
    [offering.id, row.id, actor.orgId, input.source ?? 'manual'],
  );
  return { offeringId: offering.id, studentId: row.id };
}

export async function listEnrollments(db: SaasDb, actor: Actor, offeringId: string) {
  await getOffering(db, actor, offeringId);
  const found = await db.query<{
    offering_id: string;
    student_id: string;
    display_name: string;
    email: string | null;
    status: Enrollment['status'];
    created_at: Date;
  }>(
    `SELECT e.offering_id, e.student_id, u.display_name, u.email, e.status, e.created_at
       FROM saas_enrollments e JOIN saas_users u ON u.id = e.student_id
      WHERE e.offering_id = $1 ORDER BY u.display_name, e.student_id`,
    [offeringId],
  );
  return found.rows.map((row) => ({
    offeringId: row.offering_id,
    studentId: row.student_id,
    name: row.display_name,
    email: row.email,
    status: row.status,
    createdAt: new Date(row.created_at).getTime(),
  })) as Enrollment[];
}

export async function listStudentOfferings(db: SaasDb, orgId: string, studentId: string) {
  const found = await db.query<{
    id: string;
    course_id: string;
    course_title: string;
    class_group_id: string;
    class_name: string;
  }>(
    `SELECT o.id, o.course_id, c.title AS course_title, o.class_group_id, g.name AS class_name
       FROM saas_enrollments e
       JOIN saas_offerings o ON o.id = e.offering_id AND o.status = 'active'
       JOIN saas_courses c ON c.id = o.course_id
       JOIN saas_class_groups g ON g.id = o.class_group_id
      WHERE e.student_id = $1 AND e.org_id = $2 AND e.status = 'active'
      ORDER BY c.title, g.name`,
    [studentId, orgId],
  );
  return found.rows.map((row) => ({
    offeringId: row.id,
    courseId: row.course_id,
    courseTitle: row.course_title,
    classGroupId: row.class_group_id,
    className: row.class_name,
  }));
}

export interface StudentCourseLesson {
  stageId: string;
  title: string;
  order: number;
}

export interface StudentCourse {
  courseId: string;
  courseTitle: string;
  offeringId: string;
  className: string;
  lessons: StudentCourseLesson[];
}

/**
 * U16-c: what a student actually opens from their own home page.
 *
 * Only active offerings they are enrolled in, and only lessons a student is
 * allowed to read (published, not deleted). A draft lesson must not leak to the
 * student just because the offering is theirs.
 */
export async function listStudentCourses(
  db: SaasDb,
  orgId: string,
  studentId: string,
): Promise<StudentCourse[]> {
  const offerings = await listStudentOfferings(db, orgId, studentId);
  const courses: StudentCourse[] = [];
  for (const offering of offerings) {
    const lessons = await db.query<{ stage_id: string; title: string }>(
      `SELECT l.stage_id, l.title FROM saas_lessons l
         JOIN stage_meta s ON s.stage_id = l.stage_id AND s.deleted_at IS NULL
        WHERE l.course_id = $1 AND l.org_id = $2 AND s.is_public = true
        ORDER BY l.created_at, l.stage_id`,
      [offering.courseId, orgId],
    );
    courses.push({
      courseId: offering.courseId,
      courseTitle: offering.courseTitle,
      offeringId: offering.offeringId,
      className: offering.className,
      lessons: lessons.rows.map((row, index) => ({
        stageId: row.stage_id,
        title: row.title,
        order: index + 1,
      })),
    });
  }
  return courses;
}

export async function courseForLesson(db: SaasDb, orgId: string, stageId: string) {
  const found = await db.query<{
    course_id: string | null;
    chapter_id: string | null;
    offering_id: string | null;
    title: string | null;
  }>(
    `SELECT l.course_id, l.chapter_id, l.offering_id, c.title
       FROM saas_lessons l LEFT JOIN saas_courses c ON c.id = l.course_id
      WHERE l.stage_id = $1 AND l.org_id = $2`,
    [stageId, orgId],
  );
  const row = found.rows[0];
  if (!row) return null;
  return {
    courseId: row.course_id,
    chapterId: row.chapter_id,
    offeringId: row.offering_id,
    courseTitle: row.title,
  };
}

/**
 * Create the course structure for a lesson prepared through the legacy
 * class-only path. Called inside the lesson insert transaction.
 */
export async function createLegacyCourseStructure(
  db: SaasDb,
  input: {
    orgId: string;
    userId: string;
    classGroupId: string;
    title: string;
    grade: string;
    subject: string;
  },
) {
  const courseId = randomUUID();
  const chapterId = randomUUID();
  const offeringId = randomUUID();
  await db.query(
    `INSERT INTO saas_courses (id, org_id, title, grade, subject, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [courseId, input.orgId, input.title, input.grade, input.subject, input.userId],
  );
  await db.query(
    `INSERT INTO saas_course_team (course_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [courseId, input.userId],
  );
  await db.query(
    `INSERT INTO saas_course_chapters (id, course_id, title, order_index) VALUES ($1, $2, '课程内容', 0)`,
    [chapterId, courseId],
  );
  await db.query(
    `INSERT INTO saas_offerings (id, org_id, course_id, class_group_id) VALUES ($1, $2, $3, $4)`,
    [offeringId, input.orgId, courseId, input.classGroupId],
  );
  return { courseId, chapterId, offeringId };
}
