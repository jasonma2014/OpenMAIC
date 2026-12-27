import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup } from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import { createCourse, createOffering } from '@/lib/saas/courses';
import { createStudentInvite } from '@/lib/saas/invites';
import { lessonResults, reviewLessonAnswer, submitLessonQuiz } from '@/lib/saas/learning-results';
import { importStudentRoster } from '@/lib/saas/roster';
import { setTestSeat } from '@/lib/saas/data-origin';
import { listAuditEvents } from '@/lib/saas/audit';
import type { Scene } from '@/lib/types/stage';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let admin: { userId: string; orgId: string; role: 'org_admin' };
let teacher: { userId: string; orgId: string; role: 'teacher' };
let student: { userId: string; orgId: string; role: 'student' };
let seatStudentId = '';
let offeringId = '';
let stageId = '';
let quiz: Scene;

beforeAll(async () => {
  await ensureSaasSchema(db);
  await database.exec(
    'CREATE TABLE stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  const schools = schoolRepository(db);
  const owner = await registerEmailAccount({
    schools,
    email: 'audit-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: owner.id,
    orgName: '审计学校',
    now: Date.now(),
    signupCredit: 0,
  });
  admin = { userId: owner.id, orgId: org.id, role: 'org_admin' };

  const plain = await registerEmailAccount({
    schools,
    email: 'audit-teacher@school.test',
    password: 'classroom-pass',
    name: '老师',
    kind: 'teacher',
  });
  await db.query(
    "INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'teacher')",
    [org.id, plain.id],
  );
  teacher = { userId: plain.id, orgId: org.id, role: 'teacher' };

  const pupil = await registerEmailAccount({
    schools,
    email: 'audit-pupil@school.test',
    password: 'classroom-pass',
    name: '旁听',
    kind: 'student',
  });
  await db.query(
    "INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'student')",
    [org.id, pupil.id],
  );
  student = { userId: pupil.id, orgId: org.id, role: 'student' };

  const group = await createClassGroup({
    schools,
    actorUserId: owner.id,
    orgId: org.id,
    name: '一班',
    adminUserId: owner.id,
  });
  const course = await createCourse(db, admin, {
    title: '审计课',
    grade: '三年级',
    subject: '数学',
    chapters: ['第一章'],
  });
  offeringId = (await createOffering(db, admin, { courseId: course.id, classGroupId: group.id }))
    .id;
  const lesson = await prepareLesson(db, {
    ...admin,
    classGroupId: group.id,
    title: '第一章',
    courseId: course.id,
    offeringId,
  });
  stageId = lesson.stageId;
  await db.query('INSERT INTO stage_meta (stage_id, owner_id, is_public) VALUES ($1, $2, true)', [
    stageId,
    org.id,
  ]);
  quiz = {
    id: 'quiz-audit',
    stageId,
    type: 'quiz',
    title: '练习',
    order: 1,
    content: {
      type: 'quiz',
      questions: [{ id: 'a1', type: 'short_answer', question: '说说你的做法' }],
    },
  };
  const invite = await createStudentInvite(db, admin, {
    email: 'audit-seat@school.test',
    name: '在册学生',
    offeringId,
  });
  seatStudentId = invite.studentId;
});

afterAll(() => database.close());

it('records a class-result read without copying answers or contact details', async () => {
  const report = await lessonResults(db, admin, stageId, offeringId);
  // U16-e identity minimisation: no email field survives into the payload.
  expect(report.students.every((row) => !('email' in row))).toBe(true);

  const events = await listAuditEvents(db, admin);
  const read = events?.find((event) => event.action === 'results.read');
  expect(read?.targetId).toBe(stageId);
  // An administrator reads this to account for actions, so it names the actor.
  expect(read?.actorName).toBe('管理员');
  expect(JSON.stringify(read)).not.toContain('@');
});

it('records who changed a mark', async () => {
  await submitLessonQuiz(
    db,
    { userId: seatStudentId, orgId: admin.orgId, role: 'student' },
    stageId,
    { sceneId: quiz.id, attemptId: 'attempt-audit', answers: { a1: '先算加法' } },
    async () => quiz,
  );
  await reviewLessonAnswer(db, admin, stageId, {
    studentId: seatStudentId,
    sceneId: quiz.id,
    attemptId: 'attempt-audit',
    questionId: 'a1',
    correct: true,
    offeringId,
  });
  const events = await listAuditEvents(db, admin);
  const review = events?.find((event) => event.action === 'answer.review');
  expect(review).toMatchObject({ targetId: stageId, detail: { question: 'a1', correct: true } });
  expect(JSON.stringify(review)).not.toContain('先算加法');
});

it('records a roster import with counts only', async () => {
  await importStudentRoster(db, admin, { offeringId, csv: 'imported@school.test,名册生' });
  const events = await listAuditEvents(db, admin);
  const imported = events?.find((event) => event.action === 'roster.import');
  expect(imported).toMatchObject({ targetId: offeringId, detail: { created: 1, errors: 0 } });
  expect(JSON.stringify(imported)).not.toContain('@');
});

it('records a test-seat decision', async () => {
  await setTestSeat(db, admin, seatStudentId, true);
  const events = await listAuditEvents(db, admin);
  expect(events?.find((event) => event.action === 'seat.set')).toMatchObject({
    targetId: seatStudentId,
    detail: { isTest: true },
  });
});

it('keeps the trail readable only by a school administrator', async () => {
  expect(await listAuditEvents(db, teacher)).toBeNull();
  expect(await listAuditEvents(db, student)).toBeNull();
});
