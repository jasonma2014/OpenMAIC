import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, SchoolError } from '@/lib/saas/school';
import { createCourse } from '@/lib/saas/courses';
import { extractKnowledgePoints } from '@/lib/saas/knowledge-extract';
import { listKnowledgeEdges, listKnowledgePoints } from '@/lib/saas/knowledge';

const database = new PGlite();
const adapt = (c: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    c.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const connection = database;
const db = adapt(database);
let teacher: { userId: string; orgId: string; role: 'teacher' };
let courseId = '';

beforeAll(async () => {
  await ensureSaasSchema(db);
  const schools = schoolRepository(db);
  const admin = await registerEmailAccount({
    schools,
    email: 'ex-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: admin.id,
    orgName: '抽取学校',
    now: Date.now(),
    signupCredit: 0,
  });
  teacher = { userId: admin.id, orgId: org.id, role: 'teacher' };
  courseId = (
    await createCourse(db, teacher, {
      title: 'WEBGIS',
      grade: '本科',
      subject: '地理',
      chapters: ['一'],
    })
  ).id;
});
afterAll(() => database.close());

const reply = JSON.stringify({
  points: [
    { title: '坐标系', summary: '常见坐标系', sourceRef: 'p.12' },
    { title: '投影', summary: '', sourceRef: '' },
  ],
  edges: [{ from: '坐标系', to: '投影', kind: 'prerequisite' }],
});

it('writes candidates as drafts and links their relation', async () => {
  let seen = '';
  const result = await extractKnowledgePoints(db, teacher, {
    courseId,
    text: '这一段资料介绍坐标系与地图投影的关系，用来测试抽取。',
    generate: async (prompt) => {
      seen = prompt;
      return reply;
    },
  });
  expect(seen).toContain('坐标系与地图投影');
  expect(result).toEqual({ created: 2, edges: 1, skipped: 0 });
  const points = await listKnowledgePoints(db, teacher, courseId);
  expect(points.map((p) => p.title)).toEqual(['坐标系', '投影']);
  expect(points.every((p) => p.status === 'draft')).toBe(true);
  expect((await listKnowledgeEdges(db, teacher, courseId)).map((e) => e.kind)).toEqual([
    'prerequisite',
  ]);
});

it('adds nothing the second time and never approves anything', async () => {
  const again = await extractKnowledgePoints(db, teacher, {
    courseId,
    text: '这一段资料介绍坐标系与地图投影的关系，用来测试抽取。',
    generate: async () => reply,
  });
  expect(again).toEqual({ created: 0, edges: 0, skipped: 2 });
  expect(
    (await listKnowledgePoints(db, teacher, courseId)).every((p) => p.status === 'draft'),
  ).toBe(true);
});

it('refuses thin input and students', async () => {
  await expect(
    extractKnowledgePoints(db, teacher, { courseId, text: '太短', generate: async () => reply }),
  ).rejects.toThrow(/至少/);
  await expect(
    extractKnowledgePoints(
      db,
      { userId: 'x', orgId: teacher.orgId, role: 'student' },
      {
        courseId,
        text: '这一段资料介绍坐标系与地图投影的关系，用来测试抽取。',
        generate: async () => reply,
      },
    ),
  ).rejects.toBeInstanceOf(SchoolError);
});
