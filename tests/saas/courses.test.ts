import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ensureSaasSchema, type SaasDb, type SaasPrincipal } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup, SchoolError } from '@/lib/saas/school';
import { prepareLesson, lessonDocumentAccess } from '@/lib/saas/lessons';
import {
  addCourseChapter,
  addCourseTeamMember,
  courseForLesson,
  createCourse,
  createOffering,
  enrollStudent,
  listCourseChapters,
  listCourses,
  listEnrollments,
  listOfferings,
} from '@/lib/saas/courses';
import { lessonResults, submitLessonQuiz } from '@/lib/saas/learning-results';
import type { Scene } from '@/lib/types/stage';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let actor: { userId: string; orgId: string };
let teacherB: { userId: string; orgId: string };
let otherActor: { userId: string; orgId: string };
let classA: string;
let classB: string;
let studentA: string;
let studentB: string;
let studentOutsider: string;
let courseId: string;
let chapterId: string;
let offeringA: string;
let offeringB: string;
let stageId: string;

async function addMember(orgId: string, userId: string, role: 'teacher' | 'student') {
  await db.query('INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [
    orgId,
    userId,
    role,
  ]);
}

const quiz = {
  id: 'scene-quiz',
  stageId: 'placeholder',
  title: '随堂练习',
  type: 'quiz',
  order: 0,
  content: {
    type: 'quiz',
    questions: [
      {
        id: 'q1',
        type: 'single',
        question: '1+1 等于几？',
        options: [
          { value: 'A', label: '2' },
          { value: 'B', label: '3' },
        ],
        answer: ['A'],
        points: 1,
      },
    ],
  },
  actions: [],
} as Scene;

beforeAll(async () => {
  await ensureSaasSchema(db);
  const schools = schoolRepository(db);
  const teacher = await registerEmailAccount({
    schools,
    email: 'courses-a@school.test',
    password: 'classroom-pass',
    name: '课程老师',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: teacher.id,
    orgName: '课程学校',
    now: Date.now(),
    signupCredit: 10_000,
  });
  actor = { userId: teacher.id, orgId: org.id };

  const second = await registerEmailAccount({
    schools,
    email: 'courses-b@school.test',
    password: 'classroom-pass',
    name: '另一位老师',
    kind: 'teacher',
  });
  await addMember(org.id, second.id, 'teacher');
  teacherB = { userId: second.id, orgId: org.id };

  const outsider = await registerEmailAccount({
    schools,
    email: 'courses-other@school.test',
    password: 'classroom-pass',
    name: '外校老师',
    kind: 'teacher',
  });
  const otherOrg = await createSchool({
    schools,
    userId: outsider.id,
    orgName: '另一所学校',
    now: Date.now(),
    signupCredit: 1_000,
  });
  otherActor = { userId: outsider.id, orgId: otherOrg.id };

  const first = await createClassGroup({
    schools,
    actorUserId: teacher.id,
    orgId: org.id,
    name: '一班',
    adminUserId: teacher.id,
  });
  const secondClass = await createClassGroup({
    schools,
    actorUserId: teacher.id,
    orgId: org.id,
    name: '二班',
    adminUserId: teacher.id,
  });
  classA = first.id;
  classB = secondClass.id;

  const s1 = await registerEmailAccount({
    schools,
    email: 'student-a@school.test',
    password: 'classroom-pass',
    name: '学生甲',
    kind: 'student',
  });
  const s2 = await registerEmailAccount({
    schools,
    email: 'student-b@school.test',
    password: 'classroom-pass',
    name: '学生乙',
    kind: 'student',
  });
  const s3 = await registerEmailAccount({
    schools,
    email: 'student-c@school.test',
    password: 'classroom-pass',
    name: '未选课学生',
    kind: 'student',
  });
  await addMember(org.id, s1.id, 'student');
  await addMember(org.id, s2.id, 'student');
  await addMember(org.id, s3.id, 'student');
  studentA = s1.id;
  studentB = s2.id;
  studentOutsider = s3.id;

  const course = await createCourse(
    db,
    actor,
    { title: '分数入门', grade: '三年级', subject: '数学', chapters: ['第一章', '第二章'] },
  );
  courseId = course.id;
  const chapters = await listCourseChapters(db, actor, courseId);
  chapterId = chapters[0].id;
  offeringA = (
    await createOffering(db, actor, { courseId, classGroupId: classA })
  ).id;
  offeringB = (
    await createOffering(db, actor, { courseId, classGroupId: classB })
  ).id;
  await enrollStudent(db, actor, offeringA, { userId: studentA });
  await enrollStudent(db, actor, offeringB, { userId: studentB });

  const lesson = await prepareLesson(db, {
    ...actor,
    classGroupId: classA,
    title: '分数入门',
    courseId,
    chapterId,
    offeringId: offeringA,
  });
  stageId = lesson.stageId;
  await db.query(
    'CREATE TABLE IF NOT EXISTS stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  await db.query('INSERT INTO stage_meta (stage_id, owner_id, is_public) VALUES ($1, $2, true)', [
    stageId,
    org.id,
  ]);
});

afterAll(() => database.close());

it('creates a course with chapters and lists it only for its team', async () => {
  const chapters = await listCourseChapters(db, actor, courseId);
  expect(chapters.map((chapter) => chapter.title)).toEqual(['第一章', '第二章']);
  expect((await listCourses(db, actor)).map((course) => course.id)).toContain(courseId);
  expect((await listCourses(db, teacherB)).map((course) => course.id)).not.toContain(courseId);

  await addCourseTeamMember(db, actor, courseId, { userId: teacherB.userId, role: 'assistant' });
  expect((await listCourses(db, teacherB)).map((course) => course.id)).toContain(courseId);
  await expect(
    addCourseChapter(db, teacherB, courseId, { title: '无权新增' }),
  ).rejects.toBeInstanceOf(SchoolError);
});

it('opens one course in two classes with separate enrollments', async () => {
  const offerings = await listOfferings(db, actor, courseId);
  expect(offerings.map((offering) => offering.classGroupId).sort()).toEqual(
    [classA, classB].sort(),
  );
  expect((await listEnrollments(db, actor, offeringA)).map((row) => row.studentId)).toEqual([
    studentA,
  ]);
  expect((await listEnrollments(db, actor, offeringB)).map((row) => row.studentId)).toEqual([
    studentB,
  ]);
});

it('keeps grades isolated per teaching offering', async () => {
  quiz.stageId = stageId;
  await submitLessonQuiz(
    db,
    { userId: studentA, orgId: actor.orgId },
    stageId,
    { sceneId: quiz.id, attemptId: 'attempt-a', answers: { q1: 'A' } },
    async () => quiz,
  );
  await submitLessonQuiz(
    db,
    { userId: studentB, orgId: actor.orgId },
    stageId,
    { sceneId: quiz.id, attemptId: 'attempt-b', answers: { q1: 'B' } },
    async () => quiz,
  );

  const first = await lessonResults(db, actor, stageId, offeringA);
  expect(first.offeringId).toBe(offeringA);
  expect(first.students.map((student) => student.userId)).toEqual([studentA]);
  expect(first.students[0].correct).toBe(1);

  const second = await lessonResults(db, actor, stageId, offeringB);
  expect(second.offeringId).toBe(offeringB);
  expect(second.students.map((student) => student.userId)).toEqual([studentB]);
  expect(second.students[0].incorrect).toBe(1);
});

it('records teacher preview answers without changing formal results', async () => {
  const before = await lessonResults(db, actor, stageId, offeringA);
  const preview = await submitLessonQuiz(
    db,
    { ...actor, role: 'org_admin' },
    stageId,
    { sceneId: quiz.id, attemptId: 'preview-a', answers: { q1: 'B' } },
    async () => quiz,
  );
  expect(preview.preview).toBe(true);

  const after = await lessonResults(db, actor, stageId, offeringA);
  expect(after.students).toEqual(before.students);
  expect(after.preview).toEqual({ attendance: 1, submissions: 1 });

  await expect(
    submitLessonQuiz(
      db,
      { userId: teacherB.userId, orgId: actor.orgId },
      stageId,
      { sceneId: quiz.id, attemptId: 'preview-b', answers: { q1: 'A' } },
      async () => quiz,
    ),
  ).rejects.toBeInstanceOf(SchoolError);
});

it('forbids a student outside the course and a teacher outside the course team', async () => {
  const studentPrincipal: SaasPrincipal = {
    userId: studentOutsider,
    email: 'student-c@school.test',
    orgId: actor.orgId,
    orgName: '课程学校',
    role: 'student',
    balanceMilliYuan: 0,
  };
  expect(
    await lessonDocumentAccess(db, studentPrincipal, { kind: 'read', stageId }, {
      ownerId: actor.orgId,
      isPublic: true,
    }),
  ).toBe('forbid');

  const unassigned: SaasPrincipal = {
    userId: teacherB.userId,
    email: 'courses-b@school.test',
    orgId: actor.orgId,
    orgName: '课程学校',
    role: 'teacher',
    balanceMilliYuan: 0,
  };
  expect(
    await lessonDocumentAccess(db, unassigned, { kind: 'write', stageId }, {
      ownerId: actor.orgId,
      isPublic: true,
    }),
  ).toBe('forbid');

  await expect(
    createOffering(db, otherActor, { courseId, classGroupId: classA }),
  ).rejects.toBeInstanceOf(SchoolError);
});

it('keeps the old class-only lesson path and links it to a course', async () => {
  const legacy = await prepareLesson(db, {
    ...actor,
    classGroupId: classA,
    title: '旧课程',
  });
  const linked = await courseForLesson(db, actor.orgId, legacy.stageId);
  expect(linked?.courseId).toBeTruthy();
  expect(linked?.chapterId).toBeTruthy();
  expect(linked?.offeringId).toBeTruthy();
});
