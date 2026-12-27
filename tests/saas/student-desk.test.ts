import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup } from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import { createCourse, createOffering } from '@/lib/saas/courses';
import { startAccountSession, loadDesk } from '@/lib/saas/desk';
import {
  createStudentInvite,
  acceptStudentInvite,
  revokeStudentEnrollment,
} from '@/lib/saas/invites';
import { setTestSeat } from '@/lib/saas/data-origin';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let admin: { userId: string; orgId: string; role: 'org_admin' };
let offeringId: string;
let courseId: string;
let publishedStage: string;
let draftStage: string;

beforeAll(async () => {
  await ensureSaasSchema(db);
  await database.exec(
    'CREATE TABLE stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  const schools = schoolRepository(db);
  const teacher = await registerEmailAccount({
    schools,
    email: 'desk-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: teacher.id,
    orgName: '学生首页学校',
    now: Date.now(),
    signupCredit: 0,
  });
  admin = { userId: teacher.id, orgId: org.id, role: 'org_admin' };
  const group = await createClassGroup({
    schools,
    actorUserId: teacher.id,
    orgId: org.id,
    name: '本科一班',
    adminUserId: teacher.id,
  });
  const course = await createCourse(db, admin, {
    title: 'WEBGIS 技术与地理信息服务',
    grade: '本科三年级',
    subject: '地理信息',
    chapters: ['空间数据基础'],
  });
  courseId = course.id;
  offeringId = (await createOffering(db, admin, { courseId, classGroupId: group.id })).id;
  const published = await prepareLesson(db, {
    ...admin,
    classGroupId: group.id,
    title: '空间数据基础',
    courseId,
    offeringId,
  });
  const draft = await prepareLesson(db, {
    ...admin,
    classGroupId: group.id,
    title: '坐标系与投影（草稿）',
    courseId,
    offeringId,
  });
  publishedStage = published.stageId;
  draftStage = draft.stageId;
  await db.query('INSERT INTO stage_meta (stage_id, owner_id, is_public) VALUES ($1, $2, true)', [
    publishedStage,
    org.id,
  ]);
  await db.query('INSERT INTO stage_meta (stage_id, owner_id, is_public) VALUES ($1, $2, false)', [
    draftStage,
    org.id,
  ]);
});
afterAll(() => database.close());

async function invitedDesk(email: string) {
  const invite = await createStudentInvite(db, admin, { email, name: '在册学生', offeringId });
  const accepted = await acceptStudentInvite(db, {
    token: invite.token,
    password: 'student-pass-1',
  });
  const desk = await loadDesk(db, accepted.token);
  if (!desk) throw new Error('接受邀请后应有学生工作台');
  return { invite, desk, token: accepted.token };
}

it('shows an enrolled student the course with only its published lessons', async () => {
  const { desk } = await invitedDesk('desk-student@school.test');
  expect(desk.isTest).toBe(false);
  expect(desk.courses).toEqual([
    {
      courseId,
      courseTitle: 'WEBGIS 技术与地理信息服务',
      offeringId,
      className: '本科一班',
      lessons: [{ stageId: publishedStage, title: '空间数据基础', order: 1 }],
    },
  ]);
});

it('drops the course from the student desk as soon as the enrollment is revoked', async () => {
  const { invite, token } = await invitedDesk('desk-revoked@school.test');
  expect((await loadDesk(db, token))?.courses).toHaveLength(1);
  await revokeStudentEnrollment(db, admin, offeringId, invite.studentId);
  const after = await loadDesk(db, token);
  expect(after?.courses).toEqual([]);
});

it('tells the student, in their own session, that they are a test seat', async () => {
  const { invite, token } = await invitedDesk('desk-seat@school.test');
  await setTestSeat(db, admin, invite.studentId, true);
  const desk = await loadDesk(db, token);
  expect(desk?.isTest).toBe(true);
});

it('does not hand course lists to teachers through the student field', async () => {
  const token = await startAccountSession(db, admin.userId, admin.orgId);
  const desk = await loadDesk(db, token);
  expect(desk?.courses).toEqual([]);
  expect(desk?.isTest).toBe(false);
});

it('refuses a student session for a school they no longer belong to', async () => {
  const { invite } = await invitedDesk('desk-outsider@school.test');
  await db.query('DELETE FROM saas_memberships WHERE org_id = $1 AND user_id = $2', [
    admin.orgId,
    invite.studentId,
  ]);
  const token = await startAccountSession(db, invite.studentId, null);
  const desk = await loadDesk(db, token);
  expect(desk?.orgId).toBeNull();
  expect(desk?.courses).toEqual([]);
});
