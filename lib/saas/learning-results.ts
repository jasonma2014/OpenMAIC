import { SaasInputError, type SaasDb } from './accounts';
import { manageableClass } from './lessons';
import { SchoolError } from './school';
import { gradeChoiceQuestions } from '@/lib/quiz/grading';
import { masteryFromAnswers } from './lesson-craft';
import { isPreviewOrigin, resolveDataOrigin, type DataOrigin } from './data-origin';
import { recordAuditEvent } from './audit';
import type { Scene } from '@/lib/types/stage';

type Actor = { userId: string; orgId: string; role?: 'org_admin' | 'teacher' | 'student' };
export interface RecordedAnswer {
  questionId: string;
  question: string;
  answer: string | string[];
  answered: boolean;
  correct: boolean | null;
  comment?: string;
  followUp?: { lessonId: string; prompt: string };
}

/**
 * Which teaching offering a student is reading this stage through.
 *
 * U03: a course resource can be taught in several classes. An enrolled student
 * is scoped to an active offering of the course; a legacy course with no
 * enrollments falls back to the stage's original offering so old courses keep
 * working.
 */
export async function resolveStudentOffering(
  db: SaasDb,
  actor: Actor,
  stageId: string,
): Promise<string> {
  const allowed = await db.query<{ offering_id: string }>(
    `SELECT offering_id FROM (
       SELECT e.offering_id, 0 AS priority
         FROM saas_memberships m
         JOIN saas_lessons l ON l.stage_id = $3 AND l.org_id = m.org_id
         JOIN saas_offerings o ON o.course_id = l.course_id AND o.org_id = l.org_id AND o.status = 'active'
         JOIN saas_enrollments e ON e.offering_id = o.id AND e.student_id = m.user_id AND e.status = 'active'
         JOIN stage_meta s ON s.stage_id = l.stage_id AND s.is_public = true AND s.deleted_at IS NULL
        WHERE m.org_id = $1 AND m.user_id = $2 AND m.role = 'student'
       UNION ALL
       SELECT COALESCE(l.offering_id, ''), 1 AS priority
         FROM saas_memberships m
         JOIN saas_lessons l ON l.stage_id = $3 AND l.org_id = m.org_id
         JOIN stage_meta s ON s.stage_id = l.stage_id AND s.is_public = true AND s.deleted_at IS NULL
        WHERE m.org_id = $1 AND m.user_id = $2 AND m.role = 'student'
          AND NOT EXISTS (
            SELECT 1 FROM saas_enrollments e
              JOIN saas_offerings o ON o.id = e.offering_id
             WHERE o.course_id = l.course_id AND e.status = 'active'
          )
     ) candidate
     ORDER BY priority LIMIT 1`,
    [actor.orgId, actor.userId, stageId],
  );
  if (!allowed.rows[0]) throw new SchoolError('forbidden');
  return allowed.rows[0].offering_id;
}

export async function submitLessonQuiz(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  input: { sceneId: string; attemptId: string; answers: Record<string, string | string[]> },
  loadScene: (stageId: string, sceneId: string) => Promise<Scene | null>,
) {
  // U03 preview: a signed-in teacher or administrator views the course through
  // their own identity. Their answers are recorded as preview data and never
  // enter formal attendance or results. U16-b adds a third class: a seat an
  // administrator marked as a test student, which is also excluded.
  const origin = await resolveDataOrigin(db, actor);
  const preview = isPreviewOrigin(origin);
  const offeringId =
    origin === 'teacher_preview'
      ? (await resolveTeacherOffering(db, actor, stageId)).offeringId
      : await resolveStudentOffering(db, actor, stageId);
  if (
    !input.attemptId ||
    input.attemptId.length > 128 ||
    !input.answers ||
    typeof input.answers !== 'object'
  )
    throw new SaasInputError('练习提交格式不正确');
  const scene = await loadScene(stageId, input.sceneId);
  if (!scene || scene.stageId !== stageId || scene.content.type !== 'quiz')
    throw new SchoolError('not-found');
  for (const value of Object.values(input.answers)) {
    if (
      typeof value !== 'string' &&
      !(Array.isArray(value) && value.every((part) => typeof part === 'string'))
    )
      throw new SaasInputError('答案格式不正确');
  }
  const grades = gradeChoiceQuestions(scene.content.questions, input.answers);
  const answers: RecordedAnswer[] = scene.content.questions.map((question) => {
    const answer = input.answers[question.id] ?? '';
    const answered = Array.isArray(answer) ? answer.length > 0 : answer.trim().length > 0;
    const grade = grades.find((result) => result.questionId === question.id);
    // U01: written answers are never auto-scored. A short answer stays `null`
    // (pending review) until the class teacher confirms it through
    // reviewLessonAnswer; string containment against `analysis` is not a grade.
    // Choice questions still grade locally, and an empty choice answer is
    // definitively wrong because no answer key matched.
    const correct =
      question.type === 'short_answer' ? null : answered ? (grade?.correct ?? false) : false;
    return {
      questionId: question.id,
      question: question.question,
      answer,
      answered,
      correct,
    };
  });
  await db.transaction(async (tx) => {
    await recordAttendance(tx, actor, stageId, offeringId, origin);
    await tx.query(
      `INSERT INTO saas_quiz_submissions
         (offering_id, stage_id, org_id, user_id, scene_id, attempt_id, answers, is_preview, data_origin)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
       ON CONFLICT (offering_id, stage_id, user_id, scene_id, attempt_id) DO NOTHING`,
      [
        offeringId,
        stageId,
        actor.orgId,
        actor.userId,
        input.sceneId,
        input.attemptId,
        JSON.stringify(answers),
        preview,
        origin,
      ],
    );
  });
  const stored = await db.query<{ answers: RecordedAnswer[] }>(
    `SELECT answers FROM saas_quiz_submissions
      WHERE offering_id = $1 AND stage_id = $2 AND user_id = $3 AND scene_id = $4 AND attempt_id = $5 AND data_origin = $6`,
    [offeringId, stageId, actor.userId, input.sceneId, input.attemptId, origin],
  );
  return { answers: stored.rows[0].answers, offeringId, preview, dataOrigin: origin };
}

export async function recordAttendance(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  offeringId?: string,
  origin?: DataOrigin,
) {
  const resolvedOrigin = origin ?? (await resolveDataOrigin(db, actor));
  const resolved =
    offeringId ??
    (resolvedOrigin === 'teacher_preview'
      ? (await resolveTeacherOffering(db, actor, stageId)).offeringId
      : await resolveStudentOffering(db, actor, stageId));
  await db.query(
    `INSERT INTO saas_attendance (offering_id, stage_id, org_id, user_id, is_preview, data_origin)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (offering_id, stage_id, user_id) DO UPDATE SET last_seen_at = now()`,
    [resolved, stageId, actor.orgId, actor.userId, isPreviewOrigin(resolvedOrigin), resolvedOrigin],
  );
}

/**
 * Resolve the offering a teacher manages for a stage. A supplied id is checked
 * against the lesson's course; otherwise the stage's original offering is used.
 */
export async function resolveTeacherOffering(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  offeringId?: string,
): Promise<{ offeringId: string; classGroupId: string; courseId: string | null }> {
  const lesson = await db.query<{
    class_group_id: string;
    course_id: string | null;
    offering_id: string | null;
  }>(
    'SELECT class_group_id, course_id, offering_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
    [stageId, actor.orgId],
  );
  const row = lesson.rows[0];
  if (!row) throw new SchoolError('forbidden');
  let target = offeringId ?? row.offering_id ?? '';
  if (offeringId) {
    const offering = await db.query<{ class_group_id: string }>(
      `SELECT class_group_id FROM saas_offerings
        WHERE id = $1 AND org_id = $2 AND ($3::text IS NULL OR course_id = $3)`,
      [offeringId, actor.orgId, row.course_id],
    );
    if (!offering.rows[0]) throw new SchoolError('forbidden');
  }
  if (row.course_id) {
    const team = await db.query<{ member_role: string; team_role: string | null }>(
      `SELECT m.role AS member_role, t.role AS team_role
         FROM saas_memberships m
         LEFT JOIN saas_course_team t ON t.course_id = $3 AND t.user_id = $2
        WHERE m.org_id = $1 AND m.user_id = $2 AND m.role IN ('org_admin', 'teacher')`,
      [actor.orgId, actor.userId, row.course_id],
    );
    const access = team.rows[0];
    if (
      access?.member_role !== 'org_admin' &&
      access?.team_role !== 'owner' &&
      access?.team_role !== 'teacher'
    )
      throw new SchoolError('forbidden');
  } else {
    await manageableClass(db, actor.userId, actor.orgId, row.class_group_id);
  }
  if (!target) target = '';
  return { offeringId: target, classGroupId: row.class_group_id, courseId: row.course_id };
}

export async function reviewLessonAnswer(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  input: {
    studentId: string;
    sceneId: string;
    attemptId: string;
    questionId: string;
    correct: boolean;
    offeringId?: string;
  },
) {
  if (typeof input.correct !== 'boolean') throw new SaasInputError('请选择对或错');
  const { offeringId } = await resolveTeacherOffering(db, actor, stageId, input.offeringId);
  await db.transaction(async (tx) => {
    const found = await tx.query<{ answers: RecordedAnswer[] }>(
      `SELECT answers FROM saas_quiz_submissions
        WHERE offering_id = $1 AND stage_id = $2 AND org_id = $3 AND user_id = $4 AND scene_id = $5 AND attempt_id = $6 FOR UPDATE`,
      [
        offeringId,
        stageId,
        actor.orgId,
        input.studentId,
        input.sceneId,
        input.attemptId,
      ],
    );
    if (!found.rows[0]?.answers.some((answer) => answer.questionId === input.questionId))
      throw new SchoolError('not-found');
    const answers = found.rows[0].answers.map((answer) =>
      answer.questionId === input.questionId ? { ...answer, correct: input.correct } : answer,
    );
    await tx.query(
      `UPDATE saas_quiz_submissions SET answers = $7::jsonb
        WHERE offering_id = $1 AND stage_id = $2 AND org_id = $3 AND user_id = $4 AND scene_id = $5 AND attempt_id = $6`,
      [
        offeringId,
        stageId,
        actor.orgId,
        input.studentId,
        input.sceneId,
        input.attemptId,
        JSON.stringify(answers),
      ],
    );
    // U16-e: a changed mark is a decision about a student. Record who made it.
    await recordAuditEvent(tx, {
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'answer.review',
      targetId: stageId,
      detail: {
        student: input.studentId,
        scene: input.sceneId,
        attempt: input.attemptId,
        question: input.questionId,
        correct: input.correct,
      },
    });
  });
}

export async function lessonResults(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  offeringId?: string,
) {
  const { offeringId: target } = await resolveTeacherOffering(db, actor, stageId, offeringId);
  // U16-e: identity minimisation. A teacher needs a name and the attendance
  // facts, not every learner's email address; the email is a contact detail
  // that never had a reader in this report and does not belong in a payload
  // that can be exported or screenshotted.
  const attendance = await db.query<{
    userId: string;
    name: string;
    first_seen_at: Date;
    last_seen_at: Date;
  }>(
    `SELECT u.id AS "userId", u.display_name AS name, a.first_seen_at, a.last_seen_at
     FROM saas_attendance a JOIN saas_users u ON u.id = a.user_id
     WHERE a.offering_id = $1 AND a.stage_id = $2 AND a.org_id = $3 AND a.data_origin = 'formal' ORDER BY a.first_seen_at`,
    [target, stageId, actor.orgId],
  );
  const submissions = await db.query<{
    user_id: string;
    scene_id: string;
    attempt_id: string;
    answers: RecordedAnswer[];
  }>(
    `SELECT DISTINCT ON (user_id, scene_id) user_id, scene_id, attempt_id, answers
     FROM saas_quiz_submissions
     WHERE offering_id = $1 AND stage_id = $2 AND org_id = $3 AND data_origin = 'formal'
     ORDER BY user_id, scene_id, submitted_at DESC, attempt_id DESC`,
    [target, stageId, actor.orgId],
  );
  const students = attendance.rows.map((row) => {
    const answers = submissions.rows
      .filter((submission) => submission.user_id === row.userId)
      .flatMap((submission) =>
        submission.answers.map((answer) => ({
          ...answer,
          sceneId: submission.scene_id,
          attemptId: submission.attempt_id,
        })),
      );
    return {
      userId: row.userId,
      name: row.name,
      firstSeenAt: new Date(row.first_seen_at).getTime(),
      lastSeenAt: new Date(row.last_seen_at).getTime(),
      completed: answers.filter((answer) => answer.answered).length,
      correct: answers.filter((answer) => answer.correct === true).length,
      incorrect: answers.filter((answer) => answer.correct === false).length,
      pendingReview: answers.filter((answer) => answer.correct === null).length,
      answers,
    };
  });
  // U16-e: reading a class's learning data is auditable. Counts only: the
  // trail must not become a second copy of the answers.
  await recordAuditEvent(db, {
    orgId: actor.orgId,
    actorId: actor.userId,
    action: 'results.read',
    targetId: stageId,
    detail: { students: students.length, offering: target },
  });
  const excluded = await db.query<{
    teacher_attendance: string | number;
    teacher_submissions: string | number;
    seat_attendance: string | number;
    seat_submissions: string | number;
  }>(
    `SELECT
       (SELECT count(*) FROM saas_attendance a
         WHERE a.offering_id = $1 AND a.stage_id = $2 AND a.org_id = $3 AND a.data_origin = 'teacher_preview') AS teacher_attendance,
       (SELECT count(*) FROM saas_quiz_submissions q
         WHERE q.offering_id = $1 AND q.stage_id = $2 AND q.org_id = $3 AND q.data_origin = 'teacher_preview') AS teacher_submissions,
       (SELECT count(*) FROM saas_attendance a
         WHERE a.offering_id = $1 AND a.stage_id = $2 AND a.org_id = $3 AND a.data_origin = 'test_student') AS seat_attendance,
       (SELECT count(*) FROM saas_quiz_submissions q
         WHERE q.offering_id = $1 AND q.stage_id = $2 AND q.org_id = $3 AND q.data_origin = 'test_student') AS seat_submissions`,
    [target, stageId, actor.orgId],
  );
  const excludedRow = excluded.rows[0];
  return {
    stageId,
    offeringId: target,
    preview: {
      attendance: Number(excludedRow?.teacher_attendance ?? 0),
      submissions: Number(excludedRow?.teacher_submissions ?? 0),
    },
    // U16-b: test seats are answered by real people but are not evidence about
    // students, so they are reported apart from both formal and preview data.
    testSeats: {
      attendance: Number(excludedRow?.seat_attendance ?? 0),
      submissions: Number(excludedRow?.seat_submissions ?? 0),
    },
    mastery: masteryFromAnswers(
      students.flatMap((student) =>
        student.answers
          .filter((answer) => answer.correct !== null)
          .map((answer) => ({
            studentId: student.userId,
            studentName: student.name,
            point: answer.question,
            correct: answer.correct === true,
          })),
      ),
    ),
    students,
  };
}
