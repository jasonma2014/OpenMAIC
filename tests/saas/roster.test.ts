import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup, SchoolError } from '@/lib/saas/school';
import { createCourse, createOffering } from '@/lib/saas/courses';
import { importStudentRoster } from '@/lib/saas/roster';
import { acceptStudentInvite } from '@/lib/saas/invites';
import { loadDesk } from '@/lib/saas/desk';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let admin: { userId: string; orgId: string; role: 'org_admin' };
let outsider: { userId: string; orgId: string; role: 'teacher' };
let offeringId: string;

beforeAll(async () => {
  await ensureSaasSchema(db);
  await database.exec(
    'CREATE TABLE stage_meta (stage_id text PRIMARY KEY, owner_id text, is_public boolean, deleted_at timestamptz)',
  );
  const schools = schoolRepository(db);
  const teacher = await registerEmailAccount({
    schools,
    email: 'roster-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: teacher.id,
    orgName: '名册学校',
    now: Date.now(),
    signupCredit: 0,
  });
  admin = { userId: teacher.id, orgId: org.id, role: 'org_admin' };
  const other = await registerEmailAccount({
    schools,
    email: 'roster-outside@school.test',
    password: 'classroom-pass',
    name: '外院老师',
    kind: 'teacher',
  });
  await db.query("INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'teacher')", [
    org.id,
    other.id,
  ]);
  outsider = { userId: other.id, orgId: org.id, role: 'teacher' };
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
  offeringId = (await createOffering(db, admin, { courseId: course.id, classGroupId: group.id })).id;
});
afterAll(() => database.close());

const origin = async (email: string) => {
  const found = await db.query<{ enrollment_source: string; status: string }>(
    `SELECT e.enrollment_source, e.status FROM saas_enrollments e
       JOIN saas_users u ON u.id = e.student_id
      WHERE u.email = $1 AND e.offering_id = $2`,
    [email, offeringId],
  );
  return found.rows[0];
};

it('opens one account per roster line and marks the enrollment as imported', async () => {
  const report = await importStudentRoster(db, admin, {
    offeringId,
    csv: [
      'email,name',
      'a@roster.test,张三',
      'b@roster.test,李四',
    ].join('\n'),
  });
  expect(report.created.map((row) => row.email).sort()).toEqual([
    'a@roster.test',
    'b@roster.test',
  ]);
  expect(report.created.every((row) => row.token.length > 20)).toBe(true);
  expect(report.errors).toEqual([]);
  expect(await origin('a@roster.test')).toEqual({
    enrollment_source: 'csv',
    status: 'active',
  });
  // The generated link is a working invite, not a placeholder.
  const accepted = await acceptStudentInvite(db, {
    token: report.created[0].token,
    password: 'student-pass-1',
  });
  const desk = await loadDesk(db, accepted.token);
  expect(desk?.kind).toBe('student');
  expect(desk?.courses.map((course) => course.courseTitle)).toEqual(['WEBGIS 技术与地理信息服务']);
});

it('reports bad lines instead of silently dropping or aborting the import', async () => {
  const report = await importStudentRoster(db, admin, {
    offeringId,
    csv: [
      '\ufeffemail,name',
      'good@roster.test,好同学',
      'not-an-email,坏邮箱',
      'missing-name@roster.test,',
      'good@roster.test,重复行',
      '',
    ].join('\r\n'),
  });
  expect(report.created.map((row) => row.email)).toEqual(['good@roster.test']);
  expect(report.errors).toEqual([
    { line: 3, reason: '邮箱格式不正确' },
    { line: 4, reason: '请填写学生姓名' },
    { line: 5, reason: '文件内邮箱重复' },
  ]);
});

it('skips an email that already has an account and never resets its password', async () => {
  const schools = schoolRepository(db);
  const existing = await registerEmailAccount({
    schools,
    email: 'existing@roster.test',
    password: 'keep-this-password',
    name: '老同学',
    kind: 'student',
  });
  await db.query("INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'student')", [
    admin.orgId,
    existing.id,
  ]);
  const report = await importStudentRoster(db, admin, {
    offeringId,
    csv: 'existing@roster.test,老同学',
  });
  expect(report.created).toEqual([]);
  expect(report.skipped).toEqual([{ line: 1, email: 'existing@roster.test', reason: '已有账号' }]);
  const stored = await db.query<{ password_hash: string | null }>(
    'SELECT password_hash FROM saas_users WHERE id = $1',
    [existing.id],
  );
  expect(stored.rows[0].password_hash).toContain('scrypt$');
});

it('refuses a roster from anyone who does not manage the course', async () => {
  await expect(
    importStudentRoster(db, outsider, { offeringId, csv: 'sneaky@roster.test,插班生' }),
  ).rejects.toBeInstanceOf(SchoolError);
  const found = await db.query('SELECT id FROM saas_users WHERE email = $1', ['sneaky@roster.test']);
  expect(found.rows).toHaveLength(0);
});

it('caps a single import so one paste cannot open an unbounded number of accounts', async () => {
  const csv = Array.from({ length: 201 }, (_, index) => `bulk-${index}@roster.test,批量`).join(
    '\n',
  );
  await expect(importStudentRoster(db, admin, { offeringId, csv })).rejects.toThrow(
    /一次最多导入/,
  );
});

it('refuses an enrollment source outside the known set', async () => {
  await expect(
    db.query(
      `INSERT INTO saas_enrollments (offering_id, student_id, org_id, enrollment_source)
       VALUES ($1, (SELECT id FROM saas_users WHERE email = 'a@roster.test'), $2, 'spreadsheet')`,
      [offeringId, admin.orgId],
    ),
  ).rejects.toThrow(/saas_enrollments_source_check/);
});
