import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, SchoolError } from '@/lib/saas/school';
import { createCourse } from '@/lib/saas/courses';
import { extractKnowledgePoints } from '@/lib/saas/knowledge-extract';
import {
  addKnowledgeEdge,
  courseCoverage,
  createKnowledgePoint,
  deleteKnowledgePoint,
  exportKnowledgeGraph,
  importKnowledgeGraph,
  listKnowledgeEdges,
  listPointResources,
  listKnowledgePoints,
  listSelfAssessments,
  mergeKnowledgePoints,
  setLessonKnowledgeMapping,
  submitSelfAssessment,
  getLessonKnowledgeMapping,
  updateKnowledgePoint,
} from '@/lib/saas/knowledge';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

let teacher: { userId: string; orgId: string; role: 'teacher' };
let courseId = '';
let otherCourseId = '';

beforeAll(async () => {
  await ensureSaasSchema(db);
  const schools = schoolRepository(db);
  const admin = await registerEmailAccount({
    schools,
    email: 'kp-admin@school.test',
    password: 'classroom-pass',
    name: '管理员',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: admin.id,
    orgName: '图谱学校',
    now: Date.now(),
    signupCredit: 0,
  });
  teacher = { userId: admin.id, orgId: org.id, role: 'teacher' };
  courseId = (
    await createCourse(db, teacher, {
      title: 'WEBGIS',
      grade: '本科三年级',
      subject: '地理信息',
      chapters: ['空间数据'],
    })
  ).id;
  otherCourseId = (
    await createCourse(db, teacher, {
      title: '另一门课',
      grade: '本科三年级',
      subject: '地理信息',
      chapters: ['第一章'],
    })
  ).id;
});
afterAll(() => database.close());

it('creates points in order and lists them with their source', async () => {
  const first = await createKnowledgePoint(db, teacher, {
    courseId,
    title: ' 坐标系 ',
    summary: '常见的坐标系',
    sourceRef: '教材 p.12',
  });
  expect(first).toMatchObject({ title: '坐标系', status: 'draft', sourceRef: '教材 p.12' });
  await createKnowledgePoint(db, teacher, { courseId, title: '投影' });
  const points = await listKnowledgePoints(db, teacher, courseId);
  expect(points.map((p) => p.title)).toEqual(['坐标系', '投影']);
  expect(points.every((p) => p.courseId === courseId)).toBe(true);
});

it('approves a point and rejects a status outside the closed set', async () => {
  const [point] = await listKnowledgePoints(db, teacher, courseId);
  await updateKnowledgePoint(db, teacher, point.id, { status: 'approved' });
  expect((await listKnowledgePoints(db, teacher, courseId))[0].status).toBe('approved');
  await expect(
    updateKnowledgePoint(db, teacher, point.id, { status: 'published' }),
  ).rejects.toBeInstanceOf(Error);
});

it('refuses a relation that leaves the course, points at itself, or repeats', async () => {
  const [a, b] = await listKnowledgePoints(db, teacher, courseId);
  const foreign = await createKnowledgePoint(db, teacher, {
    courseId: otherCourseId,
    title: '别课的点',
  });
  await expect(
    addKnowledgeEdge(db, teacher, {
      courseId,
      fromId: a.id,
      toId: foreign.id,
      kind: 'prerequisite',
    }),
  ).rejects.toBeInstanceOf(SchoolError);
  await expect(
    addKnowledgeEdge(db, teacher, { courseId, fromId: a.id, toId: a.id, kind: 'prerequisite' }),
  ).rejects.toThrow(/不能和自己/);
  await addKnowledgeEdge(db, teacher, { courseId, fromId: a.id, toId: b.id, kind: 'prerequisite' });
  await expect(
    addKnowledgeEdge(db, teacher, { courseId, fromId: a.id, toId: b.id, kind: 'prerequisite' }),
  ).rejects.toThrow(/已经存在/);
  expect((await listKnowledgeEdges(db, teacher, courseId)).map((e) => e.kind)).toEqual([
    'prerequisite',
  ]);
});

it('takes relations with a deleted point and leaves none dangling', async () => {
  const [a, b] = await listKnowledgePoints(db, teacher, courseId);
  await deleteKnowledgePoint(db, teacher, a.id);
  const remaining = await listKnowledgePoints(db, teacher, courseId);
  expect(remaining.map((p) => p.id)).toEqual([b.id]);
  expect(await listKnowledgeEdges(db, teacher, courseId)).toEqual([]);
});

it('is closed to a student and writable only by course editors', async () => {
  const student = { userId: 'nobody', orgId: teacher.orgId, role: 'student' } as const;
  await expect(listKnowledgePoints(db, student, courseId)).rejects.toBeInstanceOf(SchoolError);
  await expect(
    createKnowledgePoint(db, student, { courseId, title: '偷加的点' }),
  ).rejects.toBeInstanceOf(SchoolError);
});

it('refuses a prerequisite or contains edge that would close a cycle', async () => {
  const a = await createKnowledgePoint(db, teacher, { courseId, title: '环A' });
  const b = await createKnowledgePoint(db, teacher, { courseId, title: '环B' });
  const c = await createKnowledgePoint(db, teacher, { courseId, title: '环C' });
  await addKnowledgeEdge(db, teacher, { courseId, fromId: a.id, toId: b.id, kind: 'prerequisite' });
  await addKnowledgeEdge(db, teacher, { courseId, fromId: b.id, toId: c.id, kind: 'prerequisite' });
  // c -> a would make a reachable from itself through the same kind.
  await expect(
    addKnowledgeEdge(db, teacher, { courseId, fromId: c.id, toId: a.id, kind: 'prerequisite' }),
  ).rejects.toThrow(/环/);
  // A different kind does not inherit the cycle, and related stays exempt.
  await addKnowledgeEdge(db, teacher, { courseId, fromId: c.id, toId: a.id, kind: 'related' });
});

it('merges a point into another, re-aiming its relations and filling blanks', async () => {
  const keeper = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '投影的构造步骤',
    summary: '先建形状模型，再做坐标变换',
  });
  const discard = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '设计与构造',
    sourceRef: '教材 p.40',
  });
  const other = await createKnowledgePoint(db, teacher, { courseId, title: '地球形状模型' });
  // discard 的先修链：地球形状模型 → 设计与构造；再加 设计与构造 → keeper（合并后成自环，应被丢弃）。
  await addKnowledgeEdge(db, teacher, {
    courseId,
    fromId: other.id,
    toId: discard.id,
    kind: 'prerequisite',
  });
  await addKnowledgeEdge(db, teacher, {
    courseId,
    fromId: discard.id,
    toId: keeper.id,
    kind: 'prerequisite',
  });
  // keeper 已有 related → 合并后 discard 侧的重复 related 应被丢弃。
  await addKnowledgeEdge(db, teacher, {
    courseId,
    fromId: keeper.id,
    toId: other.id,
    kind: 'related',
  });
  await addKnowledgeEdge(db, teacher, {
    courseId,
    fromId: discard.id,
    toId: other.id,
    kind: 'related',
  });
  await updateKnowledgePoint(db, teacher, keeper.id, { status: 'approved' });

  const result = await mergeKnowledgePoints(db, teacher, {
    courseId,
    fromId: discard.id,
    intoId: keeper.id,
  });
  // moved: 地球形状模型→keeper；dropped: keeper→keeper 自环 + keeper→other 重复 related。
  expect(result.edgesMoved).toBe(1);
  expect(result.edgesDropped).toBe(2);

  const points = await listKnowledgePoints(db, teacher, courseId);
  expect(points.find((p) => p.id === discard.id)).toBeUndefined();
  const merged = points.find((p) => p.id === keeper.id)!;
  expect(merged.summary).toBe('先建形状模型，再做坐标变换'); // keeper 的非空 summary 保留
  expect(merged.sourceRef).toBe('教材 p.40'); // discard 补上空白
  expect(merged.status).toBe('approved');

  const edges = await listKnowledgeEdges(db, teacher, courseId);
  const involved = new Set([keeper.id, discard.id, other.id]);
  const pair = (e: { fromId: string; toId: string; kind: string }) =>
    `${e.fromId}->${e.toId}:${e.kind}`;
  expect(
    edges
      .filter((e) => involved.has(e.fromId) && involved.has(e.toId))
      .map(pair)
      .sort(),
  ).toEqual(
    [
      `${other.id}->${keeper.id}:prerequisite`, // 先修链经重指后存活
      `${keeper.id}->${other.id}:related`,
    ].sort(),
  );
});

it('maps an existing lesson to a chapter and knowledge points, replacing the set', async () => {
  // A minimal lesson row: the mapping functions only need its course link.
  const classGroup = `cg_${crypto.randomUUID()}`;
  await db.query(
    'INSERT INTO saas_class_groups (id, org_id, name, admin_user_id) VALUES ($1, $2, $3, $4)',
    [classGroup, teacher.orgId, '映射班', teacher.userId],
  );
  const stageId = `st_${crypto.randomUUID()}`;
  await db.query(
    `INSERT INTO saas_lessons (stage_id, org_id, class_group_id, title, created_by, course_id)
     VALUES ($1, $2, $3, '旧课件', $4, $5)`,
    [stageId, teacher.orgId, classGroup, teacher.userId, courseId],
  );
  const chapter = await db.query<{ id: string }>(
    'SELECT id FROM saas_course_chapters WHERE course_id = $1 ORDER BY order_index LIMIT 1',
    [courseId],
  );
  const [p1, p2] = await listKnowledgePoints(db, teacher, courseId);

  await setLessonKnowledgeMapping(db, teacher, {
    stageId,
    chapterId: chapter.rows[0].id,
    pointIds: [p1.id, p2.id],
  });
  let mapping = await getLessonKnowledgeMapping(db, teacher, stageId);
  expect(mapping.chapterId).toBe(chapter.rows[0].id);
  expect(mapping.pointIds).toEqual([p1.id, p2.id]); // ordered by the points' order_index

  // Sending a shorter list replaces the whole set, not an append.
  await setLessonKnowledgeMapping(db, teacher, { stageId, pointIds: [p2.id] });
  mapping = await getLessonKnowledgeMapping(db, teacher, stageId);
  expect(mapping.pointIds).toEqual([p2.id]);
  expect(mapping.chapterId).toBe(chapter.rows[0].id); // untouched when not sent

  // A point from another course can never be attached.
  const foreign = await createKnowledgePoint(db, teacher, {
    courseId: otherCourseId,
    title: '外课点',
  });
  await expect(
    setLessonKnowledgeMapping(db, teacher, { stageId, pointIds: [foreign.id] }),
  ).rejects.toBeInstanceOf(SchoolError);
  expect((await getLessonKnowledgeMapping(db, teacher, stageId)).pointIds).toEqual([p2.id]);
});

it('writes an audit event when merging knowledge points', async () => {
  const a = await createKnowledgePoint(db, teacher, { courseId, title: '审计A' });
  const b = await createKnowledgePoint(db, teacher, { courseId, title: '审计B' });
  await mergeKnowledgePoints(db, teacher, { courseId, fromId: a.id, intoId: b.id });
  const events = await db.query<{ action: string; target_id: string }>(
    "SELECT action, target_id FROM saas_audit_events WHERE action = 'knowledge.merge' AND target_id = $1",
    [b.id],
  );
  expect(events.rows.length).toBe(1);
});

it('exports and imports a graph with matching counts', async () => {
  const before = await exportKnowledgeGraph(db, teacher, courseId);
  const pointCount = before.points.length;
  const edgeCount = before.edges.length;
  expect(pointCount).toBeGreaterThan(0);

  // Import into the other course: it already holds a few points from earlier
  // tests, so only the delta is created and nothing of theirs is skipped.
  const otherBefore = await exportKnowledgeGraph(db, teacher, otherCourseId);
  const imported = await importKnowledgeGraph(db, teacher, {
    courseId: otherCourseId,
    graph: before,
  });
  expect(imported).toEqual({
    pointsCreated: pointCount,
    pointsSkipped: 0,
    edgesCreated: edgeCount,
    edgesSkipped: 0,
  });
  const after = await exportKnowledgeGraph(db, teacher, otherCourseId);
  expect(after.points).toHaveLength(otherBefore.points.length + pointCount);
  expect(after.edges).toHaveLength(edgeCount);

  // Re-importing the same file adds nothing: every point is an exact-title
  // duplicate, and every edge already exists or crosses into imported titles.
  const again = await importKnowledgeGraph(db, teacher, {
    courseId: otherCourseId,
    graph: before,
  });
  expect(again).toEqual({
    pointsCreated: 0,
    pointsSkipped: pointCount,
    edgesCreated: 0,
    edgesSkipped: edgeCount,
  });

  // Edges whose endpoints are not in the file, and self-loops, never arrive.
  const partial = await importKnowledgeGraph(db, teacher, {
    courseId: otherCourseId,
    graph: {
      points: [{ title: '孤立点' }],
      edges: [
        { from: '孤立点', to: '不存在', kind: 'prerequisite' },
        { from: '孤立点', to: '孤立点', kind: 'related' },
      ],
    },
  });
  expect(partial).toEqual({ pointsCreated: 1, pointsSkipped: 0, edgesCreated: 0, edgesSkipped: 2 });
});

it('lists the lessons linked to a point and refuses outsiders', async () => {
  const classGroup = `cg_${crypto.randomUUID()}`;
  await db.query(
    'INSERT INTO saas_class_groups (id, org_id, name, admin_user_id) VALUES ($1, $2, $3, $4)',
    [classGroup, teacher.orgId, '资源班', teacher.userId],
  );
  const stageId = `st_${crypto.randomUUID()}`;
  await db.query(
    `INSERT INTO saas_lessons (stage_id, org_id, class_group_id, title, created_by, course_id)
     VALUES ($1, $2, $3, '投影入门课', $4, $5)`,
    [stageId, teacher.orgId, classGroup, teacher.userId, courseId],
  );
  const [point] = await listKnowledgePoints(db, teacher, courseId);
  await db.query(
    'INSERT INTO saas_lesson_knowledge (lesson_id, point_id, org_id) VALUES ($1, $2, $3)',
    [stageId, point.id, teacher.orgId],
  );
  const resources = await listPointResources(db, teacher, point.id);
  expect(resources).toEqual([{ stageId, title: '投影入门课' }]);

  const student = { userId: 'someone', orgId: teacher.orgId, role: 'student' } as const;
  await expect(listPointResources(db, student, point.id)).rejects.toBeInstanceOf(SchoolError);
});

it('creates objective and question nodes and links them to points with covers', async () => {
  const objective = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '掌握投影分类',
    kind: 'objective',
  });
  const question = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '为什么球面无法无失真展开？',
    kind: 'question',
    standardAnswer: '高斯绝妙定理：内蕴曲率不随嵌入改变',
  });
  const [point] = await listKnowledgePoints(db, teacher, courseId);
  expect(objective.kind).toBe('objective');
  expect(question.standardAnswer).toContain('高斯');

  await addKnowledgeEdge(db, teacher, {
    courseId,
    fromId: objective.id,
    toId: point.id,
    kind: 'covers',
  });
  // covers may not run knowledge -> anything, nor point at a question.
  await expect(
    addKnowledgeEdge(db, teacher, {
      courseId,
      fromId: point.id,
      toId: objective.id,
      kind: 'covers',
    }),
  ).rejects.toThrow(/covers/);

  // Coverage is a formal-graph view: only approved nodes count. Approve the
  // objective and its point, then read coverage.
  await updateKnowledgePoint(db, teacher, objective.id, { status: 'approved' });
  await updateKnowledgePoint(db, teacher, point.id, { status: 'approved' });
  const coverage = await courseCoverage(db, teacher, courseId);
  expect(coverage.objectives).toEqual([
    { objectiveId: objective.id, title: '掌握投影分类', pointIds: [point.id] },
  ]);
  // Everything else in this course is uncovered by any objective.
  expect(coverage.uncoveredPointIds.length).toBeGreaterThan(0);
});

it('records self-assessments with the data origin of the answerer', async () => {
  const question = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '什么是地图投影？',
    kind: 'question',
    standardAnswer: '把球面展平为平面的数学方法',
  });
  // Teacher preview first, then update the question and check the snapshot.
  const preview = await submitSelfAssessment(db, teacher, {
    questionId: question.id,
    answer: '把球面画到平面上',
    rating: 'partial',
  });
  expect(preview.dataOrigin).toBe('teacher_preview');
  expect(preview.standardAnswer).toBe('把球面展平为平面的数学方法');
  await updateKnowledgePoint(db, teacher, question.id, { standardAnswer: '改后的答案' });
  const later = await listSelfAssessments(db, teacher, question.id);
  expect(later).toHaveLength(1);
  expect(later[0].standardAnswer).toBe('把球面展平为平面的数学方法'); // snapshot survives edits

  // A student who is not enrolled has no claim, reviewed question or not.
  const student = { userId: 'stu1', orgId: teacher.orgId, role: 'student' } as const;
  await expect(
    submitSelfAssessment(db, student, {
      questionId: question.id,
      answer: '不知道',
      rating: 'not_yet',
    }),
  ).rejects.toBeInstanceOf(SchoolError);

  // Enroll the student, and an unreviewed question still refuses them.
  const studentId = 'stu_row_self_assess';
  await db.query(
    "INSERT INTO saas_users (id, email, password_hash) VALUES ($1, 'selfassess@school.test', 'x') ON CONFLICT DO NOTHING",
    [studentId],
  );
  await db.query(
    "INSERT INTO saas_memberships (org_id, user_id, role) VALUES ($1, $2, 'student') ON CONFLICT DO NOTHING",
    [teacher.orgId, studentId],
  );
  const classGroup = `cg_${crypto.randomUUID()}`;
  await db.query(
    'INSERT INTO saas_class_groups (id, org_id, name, admin_user_id) VALUES ($1, $2, $3, $4)',
    [classGroup, teacher.orgId, '自评班', teacher.userId],
  );
  const offering = `of_${crypto.randomUUID()}`;
  await db.query(
    "INSERT INTO saas_offerings (id, org_id, course_id, class_group_id, status) VALUES ($1, $2, $3, $4, 'active')",
    [offering, teacher.orgId, courseId, classGroup],
  );
  await db.query(
    "INSERT INTO saas_enrollments (offering_id, student_id, org_id, status) VALUES ($1, $2, $3, 'active')",
    [offering, studentId, teacher.orgId],
  );
  const enrolled = { userId: studentId, orgId: teacher.orgId, role: 'student' } as const;
  await expect(
    submitSelfAssessment(db, enrolled, {
      questionId: question.id,
      answer: '不知道',
      rating: 'not_yet',
    }),
  ).rejects.toThrow(/审查/);
  await updateKnowledgePoint(db, teacher, question.id, { status: 'approved' });
  const formal = await submitSelfAssessment(db, enrolled, {
    questionId: question.id,
    answer: '展平球面的方法',
    rating: 'mastered',
  });
  expect(formal.dataOrigin).toBe('formal');

  // Rating outside the closed set is rejected.
  await expect(
    submitSelfAssessment(db, teacher, { questionId: question.id, answer: 'x', rating: 'good' }),
  ).rejects.toThrow(/mastered/);
});

it('extracts ideological candidates as drafts and audits the review', async () => {
  const result = await extractKnowledgePoints(db, teacher, {
    courseId,
    text: '这一段资料介绍坐标系与地图投影的关系，用来测试抽取。',
    kind: 'ideological',
    generate: async (prompt) => {
      expect(prompt).toContain('思政元素');
      return JSON.stringify({
        points: [
          {
            title: '严谨求实的科学精神',
            summary: '投影变形研究对精度的一丝不苟',
            sourceRef: '资料第 1 段',
          },
        ],
        edges: [],
      });
    },
  });
  expect(result).toMatchObject({ created: 1, edges: 0 });

  const points = await listKnowledgePoints(db, teacher, courseId);
  const candidate = points.find((point) => point.title === '严谨求实的科学精神');
  expect(candidate?.kind).toBe('ideological');
  expect(candidate?.status).toBe('draft');
  expect(candidate?.sourceRef).toBe('资料第 1 段');

  // The teacher approves it; the audit trail must answer who and when.
  const before = await db.query<{ count: string }>(
    "SELECT count(*) AS count FROM saas_audit_events WHERE action = 'knowledge.review'",
  );
  await updateKnowledgePoint(db, teacher, candidate!.id, { status: 'approved' });
  const events = await db.query<{ actor_id: string; target_id: string }>(
    "SELECT actor_id, target_id FROM saas_audit_events WHERE action = 'knowledge.review'",
  );
  expect(Number(before.rows[0].count) + 1).toBe(events.rows.length);
  expect(events.rows.at(-1)).toMatchObject({ actor_id: teacher.userId, target_id: candidate!.id });

  // Approving twice must not double-record.
  await updateKnowledgePoint(db, teacher, candidate!.id, { status: 'approved' });
  const after = await db.query<{ count: string }>(
    "SELECT count(*) AS count FROM saas_audit_events WHERE action = 'knowledge.review'",
  );
  expect(Number(after.rows[0].count)).toBe(events.rows.length);
});

it('downgrades an unknown node kind to knowledge through the API path', async () => {
  const created = await createKnowledgePoint(db, teacher, {
    courseId,
    title: '普通点',
    kind: 'not-a-kind',
  });
  expect(created.kind).toBe('knowledge');
});
