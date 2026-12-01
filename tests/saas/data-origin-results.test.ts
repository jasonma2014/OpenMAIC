import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import {
  registerEmailAccount,
  createSchool,
  createClassGroup,
  applyToSchool,
  decideJoinRequest,
} from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import {
  lessonResults,
  recordAttendance,
  submitLessonQuiz,
} from '@/lib/saas/learning-results';
import { setTestSeat } from '@/lib/saas/data-origin';
import type { Scene } from '@/lib/types/stage';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let teacher: { userId: string; orgId: string; role: 'org_admin' };
let enrolled: { userId: string; orgId: string; role: 'student' };
let testSeat: { userId: string; orgId: string; role: 'student' };
let stageId: string;
let quiz: Scene;

beforeAll(async () => {
  await ensureSaasSchema(db);
  await database.exec(
    'CREATE TABLE stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  const schools = schoolRepository(db);
  const admin = await registerEmailAccount({
    schools,
    email: 'teacher@origin.test',
    password: 'classroom-pass',
    name: '老师',
    kind: 'teacher',
  });
  const pupil = await registerEmailAccount({
    schools,
    email: 'real@origin.test',
    password: 'classroom-pass',
    name: '真学生',
    kind: 'student',
  });
  const seat = await registerEmailAccount({
    schools,
    email: 'seat@origin.test',
    password: 'classroom-pass',
    name: '测试学生',
    kind: 'student',
  });
  const org = await createSchool({
    schools,
    userId: admin.id,
    orgName: '来源学校',
    now: Date.now(),
    signupCredit: 0,
  });
  teacher = { userId: admin.id, orgId: org.id, role: 'org_admin' };
  enrolled = { userId: pupil.id, orgId: org.id, role: 'student' };
  testSeat = { userId: seat.id, orgId: org.id, role: 'student' };
  for (const pupilId of [enrolled.userId, testSeat.userId]) {
    const request = await applyToSchool({
      schools,
      userId: pupilId,
      joinCode: org.joinCode,
      now: Date.now(),
    });
    await decideJoinRequest({
      schools,
      actorUserId: admin.id,
      requestId: request.id,
      decision: 'approve',
    });
  }
  const group = await createClassGroup({
    schools,
    actorUserId: admin.id,
    orgId: org.id,
    name: '一年级',
    adminUserId: admin.id,
  });
  stageId = (await prepareLesson(db, { ...teacher, classGroupId: group.id, title: '认数字' }))
    .stageId;
  await database.query('INSERT INTO stage_meta VALUES ($1, $2, true, NULL)', [stageId, org.id]);
  quiz = {
    id: 'quiz-origin',
    stageId,
    type: 'quiz',
    title: '练习',
    order: 1,
    content: {
      type: 'quiz',
      questions: [
        {
          id: 'o1',
          type: 'single',
          question: '1 + 1',
          options: [
            { value: 'A', label: '1' },
            { value: 'B', label: '2' },
          ],
          answer: ['B'],
        },
      ],
    },
  };
});
afterAll(() => database.close());

const originOf = async (userId: string) =>
  (
    await db.query<{ data_origin: string; is_preview: boolean }>(
      'SELECT data_origin, is_preview FROM saas_attendance WHERE stage_id = $1 AND user_id = $2',
      [stageId, userId],
    )
  ).rows[0];

it('labels a real student record as formal data', async () => {
  await recordAttendance(db, enrolled, stageId);
  expect(await originOf(enrolled.userId)).toEqual({
    data_origin: 'formal',
    is_preview: false,
  });
});

it('keeps test-seat answers out of both formal results and the teacher preview count', async () => {
  await setTestSeat(db, teacher, testSeat.userId, true);
  await recordAttendance(db, testSeat, stageId);
  await submitLessonQuiz(
    db,
    testSeat,
    stageId,
    { sceneId: quiz.id, attemptId: 'seat', answers: { o1: 'A' } },
    async () => quiz,
  );
  expect(await originOf(testSeat.userId)).toEqual({
    data_origin: 'test_student',
    is_preview: true,
  });

  const report = await lessonResults(db, teacher, stageId);
  expect(report.students.map((student) => student.userId)).not.toContain(testSeat.userId);
  expect(report.preview).toEqual({ attendance: 0, submissions: 0 });
  expect(report.testSeats).toEqual({ attendance: 1, submissions: 1 });
  expect(report.mastery.studentsNeedingHelp).toEqual([]);
});

it('counts a teacher preview separately from a test seat', async () => {
  await submitLessonQuiz(
    db,
    teacher,
    stageId,
    { sceneId: quiz.id, attemptId: 'preview', answers: { o1: 'B' } },
    async () => quiz,
  );
  const report = await lessonResults(db, teacher, stageId);
  expect(report.preview).toEqual({ attendance: 1, submissions: 1 });
  expect(report.testSeats).toEqual({ attendance: 1, submissions: 1 });
  expect(await originOf(teacher.userId)).toEqual({
    data_origin: 'teacher_preview',
    is_preview: true,
  });
});

it('does not rewrite history when a seat is marked after the student already answered', async () => {
  await recordAttendance(db, enrolled, stageId);
  expect((await originOf(enrolled.userId)).data_origin).toBe('formal');
  await setTestSeat(db, teacher, enrolled.userId, true);
  await recordAttendance(db, enrolled, stageId);
  await submitLessonQuiz(
    db,
    enrolled,
    stageId,
    { sceneId: quiz.id, attemptId: 'after-seat', answers: { o1: 'B' } },
    async () => quiz,
  );
  // The attendance row was created as formal data and stays that way; only new
  // records inherit the test-seat origin.
  expect((await originOf(enrolled.userId)).data_origin).toBe('formal');
  const later = (
    await db.query<{ scene_id: string; data_origin: string }>(
      'SELECT scene_id, data_origin FROM saas_quiz_submissions WHERE user_id = $1 AND attempt_id = $2',
      [enrolled.userId, 'after-seat'],
    )
  ).rows[0];
  expect(later.data_origin).toBe('test_student');
});

it('only an organization administrator can turn a student into a test seat', async () => {
  await expect(setTestSeat(db, enrolled, testSeat.userId, false)).rejects.toMatchObject({
    reason: 'forbidden',
  });
  await expect(
    setTestSeat(db, { ...teacher, userId: enrolled.userId }, testSeat.userId, false),
  ).rejects.toMatchObject({ reason: 'forbidden' });
});
