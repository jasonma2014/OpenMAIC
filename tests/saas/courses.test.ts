import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ensureSaasSchema, type SaasDb, type SaasPrincipal } from '@/lib/saas/accounts';
import { revokeStudentEnrollment } from '@/lib/saas/invites';
import { schoolRepository } from '@/lib/saas/school-store';
import {
  registerEmailAccount,
  createSchool,
  createClassGroup,
  SchoolError,
} from '@/lib/saas/school';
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
  listStudentCourses,
} from '@/lib/saas/courses';
import { lessonResults, submitLessonQuiz } from '@/lib/saas/learning-results';
import type { Scene } from '@/lib/types/stage';
import {
  openInlineRound,
  copyInlineQuestion,
  readInlineDraft,
  listActiveInlineOfferings,
  listUnboundInlineQuestions,
  listInlineRoundHistory,
  rebindInlineQuestion,
  saveInlineQuestion,
  readInlineRound,
  submitInlineAnswer,
  updateInlineRound,
} from '@/lib/saas/inline-quiz-store';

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

  const course = await createCourse(db, actor, {
    title: '分数入门',
    grade: '三年级',
    subject: '数学',
    chapters: ['第一章', '第二章'],
  });
  courseId = course.id;
  const chapters = await listCourseChapters(db, actor, courseId);
  chapterId = chapters[0].id;
  offeringA = (await createOffering(db, actor, { courseId, classGroupId: classA })).id;
  offeringB = (await createOffering(db, actor, { courseId, classGroupId: classB })).id;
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
    await lessonDocumentAccess(
      db,
      studentPrincipal,
      { kind: 'read', stageId },
      {
        ownerId: actor.orgId,
        isPublic: true,
      },
    ),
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
    await lessonDocumentAccess(
      db,
      unassigned,
      { kind: 'write', stageId },
      {
        ownerId: actor.orgId,
        isPublic: true,
      },
    ),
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

it('snapshots an inline question and the named class audience only once', async () => {
  const page = { stageId, sceneId: 'inline-slide', pageVersion: 'reviewed-slide' };
  const question = {
    prompt: '最终评估使用哪组数据？',
    options: [
      { id: 'a', label: '训练集' },
      { id: 'b', label: '测试集' },
    ],
    correctOptionId: 'b',
    explanation: '',
  };
  await expect(saveInlineQuestion(db, otherActor, page, 0, question)).rejects.toThrow();
  const saved = await saveInlineQuestion(db, actor, page, 0, question);
  const duplicate = { ...page, sceneId: 'inline-slide-copy', pageVersion: 'new-page' };
  expect(await copyInlineQuestion(db, actor, page, duplicate)).toEqual({ copied: true });
  expect(await readInlineDraft(db, actor, duplicate)).toMatchObject({
    revision: 1,
    needsReview: true,
    question,
  });
  await expect(copyInlineQuestion(db, actor, page, duplicate)).rejects.toThrow('题目已被修改');
  await expect(
    openInlineRound(db, actor, duplicate, {
      offeringId: offeringA,
      revision: 1,
      requestId: 'unconfirmed-copy',
      origin: 'formal',
    }),
  ).rejects.toThrow('题目或课件页已更新');
  await saveInlineQuestion(db, actor, duplicate, 1, { ...question, correctOptionId: 'a' });
  expect(await readInlineDraft(db, actor, page)).toMatchObject({ revision: 1, question });

  await expect(saveInlineQuestion(db, actor, page, 0, question)).rejects.toThrow('题目已被修改');

  const input = {
    offeringId: offeringA,
    revision: saved.revision,
    requestId: 'first',
    origin: 'formal' as const,
  };
  await expect(
    openInlineRound(db, actor, { ...page, pageVersion: 'changed' }, input),
  ).rejects.toThrow('题目或课件页已更新');
  const first = await openInlineRound(db, actor, page, input);
  expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
    status: 'OPEN',
    rosterChanged: false,
    deadline: expect.any(Date),
    serverNow: expect.any(Date),
  });
  expect(await listActiveInlineOfferings(db, actor, stageId)).toEqual([offeringA]);
  expect(await listActiveInlineOfferings(db, otherActor, stageId)).toEqual([]);
  expect(
    await listActiveInlineOfferings(db, { orgId: actor.orgId, userId: studentA }, stageId),
  ).toEqual([]);

  expect(await openInlineRound(db, actor, page, input)).toEqual(first);
  await expect(openInlineRound(db, actor, page, { ...input, requestId: 'second' })).rejects.toThrow(
    '该班已有一轮',
  );
  const audience = await db.query<{ student_id: string }>(
    'SELECT student_id FROM saas_inline_audience WHERE round_id = $1',
    [first.roundId],
  );
  expect(audience.rows.map((row) => row.student_id)).toContain(studentA);
  expect(audience.rows.map((row) => row.student_id)).not.toContain(studentB);
  await saveInlineQuestion(db, actor, page, saved.revision, { ...question, correctOptionId: 'a' });
  const snapshot = await db.query<{ question: typeof question }>(
    'SELECT question FROM saas_inline_rounds WHERE id = $1',
    [first.roundId],
  );
  expect(snapshot.rows[0]?.question).toEqual(question);
  const enrolled = { orgId: actor.orgId, userId: studentA };
  const otherClass = { orgId: actor.orgId, userId: studentB };
  await expect(readInlineRound(db, otherClass, first.roundId, false)).rejects.toThrow();
  await expect(submitInlineAnswer(db, otherClass, first.roundId, 'a')).rejects.toThrow();
  const [firstReceipt, competingReceipt] = await Promise.all([
    submitInlineAnswer(db, enrolled, first.roundId, 'b'),
    submitInlineAnswer(db, enrolled, first.roundId, 'a'),
  ]);
  expect(competingReceipt).toEqual(firstReceipt);
  expect(firstReceipt.option_id).toBe('b');
  const before = await readInlineRound(db, enrolled, first.roundId, false);
  expect(before.question).not.toHaveProperty('correctOptionId');
  expect(before).not.toHaveProperty('statistics');
  await updateInlineRound(db, actor, first.roundId, { action: 'close', version: 1 });
  expect(await listActiveInlineOfferings(db, actor, stageId)).toEqual([]);
  expect(await submitInlineAnswer(db, enrolled, first.roundId, 'a')).toEqual(firstReceipt);
  expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
    statistics: { submitted: 1, accuracy: 100 },
  });
  await updateInlineRound(db, actor, first.roundId, { action: 'reveal', version: 2 });
  expect((await readInlineRound(db, enrolled, first.roundId, false)).question).toHaveProperty(
    'correctOptionId',
    'b',
  );
  await updateInlineRound(db, actor, first.roundId, {
    action: 'void',
    version: 3,
    reason: '题干需补充',
  });
  expect(await readInlineRound(db, actor, first.roundId, true)).not.toHaveProperty('statistics');
  expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
    status: 'VOID',
    revealedAt: expect.any(Date),
    voidReason: '题干需补充',
    voidedAt: expect.any(Date),
    voidedByName: expect.any(String),
    rosterChanged: false,
  });
  expect(await listInlineRoundHistory(db, actor, stageId, offeringA, 'formal', 0)).toMatchObject({
    rounds: [{ id: first.roundId, status: 'VOID' }],
  });
  for (const [viewer, offering, origin] of [
    [otherActor, offeringA, 'formal'],
    [enrolled, offeringA, 'formal'],
    [actor, offeringB, 'formal'],
    [actor, offeringA, 'test_student'],
  ] as const) {
    expect(await listInlineRoundHistory(db, viewer, stageId, offering, origin, 0)).toEqual({
      rounds: [],
      nextOffset: null,
    });
  }

  const expired = await openInlineRound(db, actor, page, {
    ...input,
    requestId: 'expired',
    revision: 2,
  });
  await db.query(
    "UPDATE saas_inline_rounds SET deadline = clock_timestamp() - interval '1 minute' WHERE id = $1",
    [expired.roundId],
  );
  await expect(submitInlineAnswer(db, enrolled, expired.roundId, 'a')).rejects.toThrow(
    '已停止收题',
  );
  expect(await readInlineRound(db, actor, expired.roundId, true)).toMatchObject({
    status: 'CLOSED',
    version: 2,
    progress: { submitted: 0 },
  });
  expect(await saveInlineQuestion(db, actor, page, 2, null)).toEqual({
    revision: 3,
    question: null,
  });
  await expect(saveInlineQuestion(db, actor, page, 2, question)).rejects.toThrow('题目已被修改');
  await expect(
    openInlineRound(db, actor, page, { ...input, requestId: 'removed', revision: 3 }),
  ).rejects.toThrow('题目或课件页已更新');
  expect(await readInlineRound(db, enrolled, first.roundId, false)).toMatchObject({
    status: 'VOID',
    receipt: firstReceipt,
  });
  await revokeStudentEnrollment(db, actor, offeringA, studentA);
  await expect(readInlineRound(db, enrolled, first.roundId, false)).rejects.toThrow();
  expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
    rosterChanged: true,
    progress: { submitted: 1 },
  });
  await enrollStudent(db, actor, offeringA, { userId: studentA });
  await expect(readInlineRound(db, enrolled, first.roundId, false)).rejects.toThrow();
  expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
    rosterChanged: true,
    progress: { submitted: 1 },
  });
});

it('shows the same published lesson under each enrolled class with a distinct offering ID', async () => {
  const [coursesA, coursesB] = await Promise.all([
    listStudentCourses(db, actor.orgId, studentA),
    listStudentCourses(db, actor.orgId, studentB),
  ]);
  expect(coursesA).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        offeringId: offeringA,
        lessons: expect.arrayContaining([expect.objectContaining({ stageId })]),
      }),
    ]),
  );
  expect(coursesB).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        offeringId: offeringB,
        lessons: expect.arrayContaining([expect.objectContaining({ stageId })]),
      }),
    ]),
  );
});

it('recovers an orphaned draft without silently rebinding or overwriting another question', async () => {
  const source = { stageId, sceneId: 'regenerated-old-page', pageVersion: 'old-version' };
  const target = { stageId, sceneId: 'regenerated-new-page', pageVersion: 'new-version' };
  const question = {
    prompt: '哪一组数据用于最终评估？',
    options: [
      { id: 'a', label: '训练集' },
      { id: 'b', label: '测试集' },
    ],
    correctOptionId: 'b',
    explanation: '测试集用于最终评估。',
  };
  await saveInlineQuestion(db, actor, source, 0, question);
  const live = ['inline-slide-copy', target.sceneId];
  expect(await listUnboundInlineQuestions(db, actor, stageId, live)).toContainEqual({
    sceneId: source.sceneId,
    revision: 1,
    prompt: question.prompt,
  });
  await expect(listUnboundInlineQuestions(db, otherActor, stageId, live)).rejects.toThrow();
  await expect(
    rebindInlineQuestion(db, actor, target, source.sceneId, 1, 0, [...live, source.sceneId]),
  ).rejects.toThrow();
  await expect(
    rebindInlineQuestion(db, actor, target, source.sceneId, 2, 0, live),
  ).rejects.toThrow();
  expect(await rebindInlineQuestion(db, actor, target, source.sceneId, 1, 0, live)).toMatchObject({
    revision: 1,
    needsReview: true,
    question,
  });
  expect(await readInlineDraft(db, actor, source)).toMatchObject({ revision: 2, question: null });
  expect(await readInlineDraft(db, actor, target)).toMatchObject({ needsReview: true, question });
  expect(await listUnboundInlineQuestions(db, actor, stageId, live)).not.toContainEqual(
    expect.objectContaining({ sceneId: source.sceneId }),
  );
  await expect(
    rebindInlineQuestion(db, actor, target, source.sceneId, 1, 0, live),
  ).rejects.toThrow();
});

it('freezes round membership and origin while checking current teaching permissions', async () => {
  const page = { stageId, sceneId: 'membership-slide', pageVersion: 'reviewed' };
  const choice = {
    prompt: '请选择正确选项',
    options: [
      { id: 'a', label: '甲' },
      { id: 'b', label: '乙' },
    ],
    correctOptionId: 'a',
    explanation: '',
  };
  const firstStudent = { orgId: actor.orgId, userId: studentA };
  const lateStudent = { orgId: actor.orgId, userId: studentOutsider };
  await addCourseTeamMember(db, actor, courseId, { userId: teacherB.userId, role: 'teacher' });
  await saveInlineQuestion(db, teacherB, page, 0, choice);
  const launch = { offeringId: offeringA, revision: 1, origin: 'formal' as const };
  const first = await openInlineRound(db, teacherB, page, { ...launch, requestId: 'frozen-first' });

  try {
    await enrollStudent(db, actor, offeringA, { userId: studentOutsider });
    await expect(readInlineRound(db, lateStudent, first.roundId, false)).rejects.toThrow();
    await expect(submitInlineAnswer(db, lateStudent, first.roundId, 'a')).rejects.toThrow();

    await db.query(
      'UPDATE saas_memberships SET is_test = true WHERE user_id = $1 AND org_id = $2',
      [studentA, actor.orgId],
    );
    const receipt = await submitInlineAnswer(db, firstStudent, first.roundId, 'a');
    expect(await readInlineRound(db, firstStudent, first.roundId, false)).toMatchObject({
      origin: 'formal',
      receipt,
    });
    await db.query('DELETE FROM saas_course_team WHERE course_id = $1 AND user_id = $2', [
      courseId,
      teacherB.userId,
    ]);
    await expect(readInlineRound(db, teacherB, first.roundId, true)).rejects.toThrow();
    await expect(
      updateInlineRound(db, teacherB, first.roundId, { action: 'close', version: 1 }),
    ).rejects.toThrow();
    expect(await listActiveInlineOfferings(db, teacherB, stageId)).toEqual([]);
    await updateInlineRound(db, actor, first.roundId, { action: 'close', version: 1 });
    expect(await readInlineRound(db, actor, first.roundId, true)).toMatchObject({
      origin: 'formal',
      statistics: { eligible: 1, submitted: 1, accuracy: 100 },
    });

    const second = await openInlineRound(db, actor, page, { ...launch, requestId: 'frozen-next' });
    await expect(submitInlineAnswer(db, firstStudent, second.roundId, 'a')).rejects.toThrow();
    expect(await submitInlineAnswer(db, lateStudent, second.roundId, 'a')).toHaveProperty(
      'option_id',
      'a',
    );
    await updateInlineRound(db, actor, second.roundId, { action: 'close', version: 1 });
  } finally {
    await db.query(
      'UPDATE saas_memberships SET is_test = false WHERE user_id = $1 AND org_id = $2',
      [studentA, actor.orgId],
    );
    await revokeStudentEnrollment(db, actor, offeringA, studentOutsider);
  }
});
