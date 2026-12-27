import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ensureSaasSchema, SaasInputError, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import {
  createClassGroup,
  createSchool,
  registerEmailAccount,
  SchoolError,
} from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import {
  addCourseChapter,
  addCourseTeamMember,
  createCourse,
  createCourseVersion,
  createOffering,
  getCourseVersion,
  listCourseChapters,
  listCourseVersions,
  publishCourseVersion,
} from '@/lib/saas/courses';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let owner: { userId: string; orgId: string };
let teammate: { userId: string; orgId: string };
let assistant: { userId: string; orgId: string };
let outsider: { userId: string; orgId: string };
let classGroupId: string;
let courseId: string;
let firstChapterId: string;

async function addMember(orgId: string, userId: string, role: 'teacher') {
  await db.query('INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [
    orgId,
    userId,
    role,
  ]);
}

beforeAll(async () => {
  await ensureSaasSchema(db);
  const schools = schoolRepository(db);
  const ownerUser = await registerEmailAccount({
    schools,
    email: 'versions-owner@school.test',
    password: 'classroom-pass',
    name: '课程负责人',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: ownerUser.id,
    orgName: '版本验收学校',
    now: Date.now(),
    signupCredit: 10_000,
  });
  owner = { userId: ownerUser.id, orgId: org.id };

  const teammateUser = await registerEmailAccount({
    schools,
    email: 'versions-teammate@school.test',
    password: 'classroom-pass',
    name: '课程教师',
    kind: 'teacher',
  });
  await addMember(org.id, teammateUser.id, 'teacher');
  teammate = { userId: teammateUser.id, orgId: org.id };

  const assistantUser = await registerEmailAccount({
    schools,
    email: 'versions-assistant@school.test',
    password: 'classroom-pass',
    name: '课程助教',
    kind: 'teacher',
  });
  await addMember(org.id, assistantUser.id, 'teacher');
  assistant = { userId: assistantUser.id, orgId: org.id };

  const outsiderUser = await registerEmailAccount({
    schools,
    email: 'versions-outsider@school.test',
    password: 'classroom-pass',
    name: '外校教师',
    kind: 'teacher',
  });
  const otherOrg = await createSchool({
    schools,
    userId: outsiderUser.id,
    orgName: '另一所学校',
    now: Date.now(),
    signupCredit: 1_000,
  });
  outsider = { userId: outsiderUser.id, orgId: otherOrg.id };

  const group = await createClassGroup({
    schools,
    actorUserId: ownerUser.id,
    orgId: org.id,
    name: '版本班',
    adminUserId: ownerUser.id,
  });
  classGroupId = group.id;
  const course = await createCourse(db, owner, {
    title: '课程版本验收课',
    grade: '大三',
    subject: '材料科学',
    chapters: ['第一章 表面', '第二章 界面'],
  });
  courseId = course.id;
  firstChapterId = (await listCourseChapters(db, owner, courseId))[0].id;
  const offering = await createOffering(db, owner, { courseId, classGroupId });
  await prepareLesson(db, {
    ...owner,
    classGroupId,
    title: '表面能与润湿',
    courseId,
    chapterId: firstChapterId,
    offeringId: offering.id,
  });
});

afterAll(() => database.close());

it('snapshots the current course structure immutably and numbers drafts sequentially', async () => {
  const first = await createCourseVersion(db, owner, courseId, {
    changeSummary: '首版结构',
  });
  expect(first).toMatchObject({
    courseId,
    version: 1,
    status: 'draft',
    changeSummary: '首版结构',
    createdBy: owner.userId,
    createdByName: '课程负责人',
    publishedBy: null,
    publishedAt: null,
  });
  expect(first.snapshot.course.title).toBe('课程版本验收课');
  expect(first.snapshot.chapters.map((chapter) => chapter.title)).toEqual([
    '第一章 表面',
    '第二章 界面',
  ]);
  expect(first.snapshot.lessons).toEqual([
    expect.objectContaining({
      title: '表面能与润湿',
      className: '版本班',
      chapterId: firstChapterId,
    }),
  ]);
  expect(first.snapshot.team).toEqual([
    expect.objectContaining({ userId: owner.userId, role: 'owner', name: '课程负责人' }),
  ]);

  // Editing the live course afterwards must not rewrite the saved snapshot.
  await addCourseChapter(db, owner, courseId, { title: '第三章 镀膜' });
  const offering = await db.query<{ id: string }>(
    'SELECT id FROM saas_offerings WHERE course_id = $1 LIMIT 1',
    [courseId],
  );
  await prepareLesson(db, {
    ...owner,
    classGroupId,
    title: '硬质镀膜剥落',
    courseId,
    chapterId: (await listCourseChapters(db, owner, courseId))[2].id,
    offeringId: offering.rows[0].id,
  });
  const reread = await getCourseVersion(db, owner, courseId, first.id);
  expect(reread.snapshot.chapters).toHaveLength(2);
  expect(reread.snapshot.lessons).toHaveLength(1);

  const second = await createCourseVersion(db, owner, courseId, { changeSummary: '增加镀膜章节' });
  expect(second.version).toBe(2);
  expect(second.snapshot.chapters.map((chapter) => chapter.title)).toEqual([
    '第一章 表面',
    '第二章 界面',
    '第三章 镀膜',
  ]);
  expect(second.snapshot.lessons).toHaveLength(2);
  const listed = await listCourseVersions(db, owner, courseId);
  expect(listed.map((version) => [version.version, version.status])).toEqual([
    [2, 'draft'],
    [1, 'draft'],
  ]);
  await expect(
    createCourseVersion(db, owner, courseId, { changeSummary: 'x'.repeat(501) }),
  ).rejects.toBeInstanceOf(SaasInputError);
});

it('publishes one immutable version at a time and archives the previous published one', async () => {
  const versions = await listCourseVersions(db, owner, courseId);
  const v1 = versions.find((version) => version.version === 1)!;
  const v2 = versions.find((version) => version.version === 2)!;

  const published = await publishCourseVersion(db, owner, courseId, v1.id);
  expect(published).toMatchObject({
    version: 1,
    status: 'published',
    publishedBy: owner.userId,
    publishedByName: '课程负责人',
  });
  expect(published.publishedAt).toEqual(expect.any(Number));
  // Idempotent republish of the currently published version.
  expect((await publishCourseVersion(db, owner, courseId, v1.id)).status).toBe('published');

  const v2Published = await publishCourseVersion(db, owner, courseId, v2.id);
  expect(v2Published.status).toBe('published');
  const after = await listCourseVersions(db, owner, courseId);
  expect(after.find((version) => version.version === 1)).toMatchObject({
    status: 'archived',
    archivedAt: expect.any(Number),
  });
  expect(after.find((version) => version.version === 2)).toMatchObject({ status: 'published' });
  expect(after.filter((version) => version.status === 'published')).toHaveLength(1);

  await expect(publishCourseVersion(db, owner, courseId, v1.id)).rejects.toBeInstanceOf(
    SaasInputError,
  );
  // Snapshot survives the publication transition unchanged.
  const v2Detail = await getCourseVersion(db, owner, courseId, v2.id);
  expect(v2Detail.snapshot.chapters).toHaveLength(3);
  expect(v2Detail.snapshot.lessons).toHaveLength(2);
});

it('keeps version mutations with course editors and reads with the course team', async () => {
  await expect(createCourseVersion(db, teammate, courseId, {})).rejects.toBeInstanceOf(SchoolError);
  await addCourseTeamMember(db, owner, courseId, { userId: teammate.userId, role: 'teacher' });
  await addCourseTeamMember(db, owner, courseId, { userId: assistant.userId, role: 'assistant' });
  expect((await listCourseVersions(db, assistant, courseId)).length).toBeGreaterThan(0);
  expect((await listCourseVersions(db, teammate, courseId)).length).toBeGreaterThan(0);
  await expect(createCourseVersion(db, assistant, courseId, {})).rejects.toBeInstanceOf(
    SchoolError,
  );
  const v3 = await createCourseVersion(db, teammate, courseId, { changeSummary: '教师修订' });
  expect(v3.version).toBe(3);
  await expect(publishCourseVersion(db, assistant, courseId, v3.id)).rejects.toBeInstanceOf(
    SchoolError,
  );
  await expect(getCourseVersion(db, outsider, courseId, v3.id)).rejects.toBeInstanceOf(SchoolError);
  await expect(listCourseVersions(db, outsider, courseId)).rejects.toBeInstanceOf(SchoolError);
  await expect(createCourseVersion(db, otherActor(), courseId, {})).rejects.toBeInstanceOf(
    SchoolError,
  );
});

function otherActor() {
  return outsider;
}
