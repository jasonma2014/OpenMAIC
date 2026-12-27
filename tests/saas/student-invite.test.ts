import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb, type SaasPrincipal } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import {
  registerEmailAccount,
  createSchool,
  createClassGroup,
  SchoolError,
} from '@/lib/saas/school';
import { prepareLesson, lessonDocumentAccess } from '@/lib/saas/lessons';
import { createCourse, createOffering } from '@/lib/saas/courses';
import { loadDesk } from '@/lib/saas/desk';
import {
  acceptStudentInvite,
  createStudentInvite,
  revokeStudentEnrollment,
} from '@/lib/saas/invites';
import {
  lessonResults,
  recordAttendance,
  resolveStudentOffering,
} from '@/lib/saas/learning-results';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let admin: { userId: string; orgId: string; role: 'org_admin' };
let outsiderTeacher: { userId: string; orgId: string; role: 'teacher' };
let offeringId: string;
let stageId: string;

beforeAll(async () => {
  await ensureSaasSchema(db);
  await database.exec(
    'CREATE TABLE stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  const schools = schoolRepository(db);
  const teacher = await registerEmailAccount({
    schools,
    email: 'invite-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: teacher.id,
    orgName: '邀请学校',
    now: Date.now(),
    signupCredit: 0,
  });
  admin = { userId: teacher.id, orgId: org.id, role: 'org_admin' };

  const other = await registerEmailAccount({
    schools,
    email: 'invite-outsider@school.test',
    password: 'classroom-pass',
    name: '外院老师',
    kind: 'teacher',
  });
  await db.query(
    "INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'teacher')",
    [org.id, other.id],
  );
  outsiderTeacher = { userId: other.id, orgId: org.id, role: 'teacher' };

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
  const offering = await createOffering(db, admin, { courseId: course.id, classGroupId: group.id });
  offeringId = offering.id;
  const lesson = await prepareLesson(db, {
    ...admin,
    classGroupId: group.id,
    title: '空间数据基础',
    courseId: course.id,
    offeringId,
  });
  stageId = lesson.stageId;
  await db.query('INSERT INTO stage_meta (stage_id, owner_id, is_public) VALUES ($1, $2, true)', [
    stageId,
    org.id,
  ]);
});
afterAll(() => database.close());

async function invitedUser(email: string) {
  const found = await db.query<{ id: string; password_hash: string | null; kind: string }>(
    'SELECT id, password_hash, kind FROM saas_users WHERE email = $1',
    [email],
  );
  return found.rows[0];
}

it('opens a student account inside one offering instead of letting the student sign up', async () => {
  const invite = await createStudentInvite(db, admin, {
    email: 'invited@school.test',
    name: '在册学生',
    offeringId,
  });
  expect(invite.token.length).toBeGreaterThan(20);
  expect(await invitedUser('invited@school.test')).toMatchObject({
    password_hash: null,
    kind: 'student',
  });
  const membership = await db.query<{ role: string }>(
    'SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2',
    [admin.orgId, invite.studentId],
  );
  expect(membership.rows[0].role).toBe('student');
  const enrollment = await db.query<{ status: string }>(
    'SELECT status FROM saas_enrollments WHERE offering_id = $1 AND student_id = $2',
    [offeringId, invite.studentId],
  );
  expect(enrollment.rows[0].status).toBe('active');
});

it('signs the invited student in once, then refuses the spent invite', async () => {
  const invite = await createStudentInvite(db, admin, {
    email: 'accept@school.test',
    name: '来报到',
    offeringId,
  });
  const accepted = await acceptStudentInvite(db, {
    token: invite.token,
    password: 'student-pass-1',
  });
  const desk = await loadDesk(db, accepted.token);
  expect(desk).toMatchObject({ kind: 'student', orgId: admin.orgId, email: 'accept@school.test' });
  await expect(
    acceptStudentInvite(db, { token: invite.token, password: 'student-pass-2' }),
  ).rejects.toBeInstanceOf(SchoolError);
});

it('stops reading the course the moment the enrollment is revoked', async () => {
  const invite = await createStudentInvite(db, admin, {
    email: 'revoked@school.test',
    name: '退课学生',
    offeringId,
  });
  const principal: SaasPrincipal = {
    userId: invite.studentId,
    email: 'revoked@school.test',
    orgId: admin.orgId,
    orgName: '邀请学校',
    role: 'student',
    balanceMilliYuan: 0,
  };
  expect(
    await lessonDocumentAccess(
      db,
      principal,
      { kind: 'read', stageId },
      {
        ownerId: admin.orgId,
        isPublic: true,
      },
    ),
  ).toBe('allow');
  expect(await resolveStudentOffering(db, principal, stageId)).toBe(offeringId);

  await revokeStudentEnrollment(db, admin, offeringId, invite.studentId);

  expect(
    await lessonDocumentAccess(
      db,
      principal,
      { kind: 'read', stageId },
      {
        ownerId: admin.orgId,
        isPublic: true,
      },
    ),
  ).toBe('forbid');
  await expect(resolveStudentOffering(db, principal, stageId)).rejects.toMatchObject({
    reason: 'forbidden',
  });
});

it('refuses invitations from anyone who does not manage the course', async () => {
  const schools = schoolRepository(db);
  const pupil = await registerEmailAccount({
    schools,
    email: 'self-inviter@school.test',
    password: 'classroom-pass',
    name: '学生本人',
    kind: 'student',
  });
  await db.query(
    "INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'student')",
    [admin.orgId, pupil.id],
  );

  await expect(
    createStudentInvite(db, outsiderTeacher, {
      email: 'sneaky@school.test',
      name: '插班生',
      offeringId,
    }),
  ).rejects.toBeInstanceOf(SchoolError);
  await expect(
    createStudentInvite(
      db,
      { userId: pupil.id, orgId: admin.orgId, role: 'student' },
      { email: 'self@school.test', name: '自己', offeringId },
    ),
  ).rejects.toBeInstanceOf(SchoolError);
  expect(await invitedUser('sneaky@school.test')).toBeUndefined();
  expect(await invitedUser('self@school.test')).toBeUndefined();
});

it('counts an invited student as formal data and refuses strangers', async () => {
  const invite = await createStudentInvite(db, admin, {
    email: 'formal@school.test',
    name: '正式生',
    offeringId,
  });
  const accepted = await acceptStudentInvite(db, {
    token: invite.token,
    password: 'student-pass-1',
  });
  const desk = await loadDesk(db, accepted.token);
  if (!desk) throw new Error('邀请接收后应能读取学生工作台');
  await recordAttendance(db, { userId: desk.userId, orgId: admin.orgId, role: 'student' }, stageId);
  const report = await lessonResults(db, admin, stageId, offeringId);
  expect(report.students.map((student) => student.userId)).toEqual([desk.userId]);
  expect(report.testSeats).toEqual({ attendance: 0, submissions: 0 });
  const origin = await db.query<{ data_origin: string }>(
    'SELECT data_origin FROM saas_attendance WHERE stage_id = $1 AND user_id = $2',
    [stageId, desk.userId],
  );
  expect(origin.rows[0].data_origin).toBe('formal');
});
