import { randomUUID } from 'node:crypto';

import { SaasInputError, type SaasDb } from './accounts';
import { recordAuditEvent } from './audit';
import { manageableCourse } from './courses';
import { SchoolError } from './school';

export const KNOWLEDGE_EDGE_KINDS = ['prerequisite', 'contains', 'related', 'covers'] as const;
export type KnowledgeEdgeKind = (typeof KNOWLEDGE_EDGE_KINDS)[number];
export const KNOWLEDGE_NODE_KINDS = ['knowledge', 'objective', 'question', 'ideological'] as const;
export type KnowledgePointKind = (typeof KNOWLEDGE_NODE_KINDS)[number];
export const SELF_RATINGS = ['mastered', 'partial', 'not_yet'] as const;
export type SelfRating = (typeof SELF_RATINGS)[number];
export type KnowledgeStatus = 'draft' | 'approved';

type Actor = { userId: string; orgId: string; role?: 'org_admin' | 'teacher' | 'student' };

export interface KnowledgePoint {
  id: string;
  courseId: string;
  chapterId: string | null;
  title: string;
  summary: string;
  sourceRef: string;
  status: KnowledgeStatus;
  orderIndex: number;
  kind: KnowledgePointKind;
  standardAnswer: string;
  createdAt: number;
}

export interface KnowledgeEdge {
  id: string;
  courseId: string;
  fromId: string;
  toId: string;
  kind: KnowledgeEdgeKind;
  status: KnowledgeStatus;
}

/**
 * U06-a: which knowledge points a course is made of.
 *
 * An assistant on the course team may read the graph but may not change it:
 * structure is the owner's and teacher's call, exactly like course chapters.
 */
async function editableCourse(db: SaasDb, actor: Actor, courseId: string) {
  const course = await manageableCourse(db, actor, courseId);
  if (course.role === 'assistant') throw new SchoolError('forbidden');
  return course;
}

function assertTitle(value: unknown): string {
  if (typeof value !== 'string') throw new SaasInputError('请填写知识点名称');
  const title = value.trim();
  if (!title || title.length > 120) throw new SaasInputError('知识点名称需为 1–120 个字符');
  return title;
}

export async function createKnowledgePoint(
  db: SaasDb,
  actor: Actor,
  input: {
    courseId: unknown;
    title: unknown;
    summary?: unknown;
    chapterId?: unknown;
    sourceRef?: unknown;
    kind?: unknown;
    standardAnswer?: unknown;
  },
): Promise<KnowledgePoint> {
  const courseId = typeof input.courseId === 'string' ? input.courseId : '';
  await editableCourse(db, actor, courseId);
  const chapterId = typeof input.chapterId === 'string' && input.chapterId ? input.chapterId : null;
  const title = assertTitle(input.title);
  const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 2000) : '';
  const sourceRef = typeof input.sourceRef === 'string' ? input.sourceRef.trim().slice(0, 500) : '';
  const kind = (KNOWLEDGE_NODE_KINDS as readonly string[]).includes(String(input.kind))
    ? (input.kind as KnowledgePointKind)
    : 'knowledge';
  const standardAnswer =
    typeof input.standardAnswer === 'string' ? input.standardAnswer.trim().slice(0, 5000) : '';
  const id = `kp_${randomUUID()}`;
  await db.query(
    `INSERT INTO saas_knowledge_points
       (id, org_id, course_id, chapter_id, title, summary, source_ref, created_by, order_index,
        kind, standard_answer)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
             COALESCE((SELECT max(order_index) + 1 FROM saas_knowledge_points
                        WHERE org_id = $2 AND course_id = $3), 1),
             $9, $10)`,
    [
      id,
      actor.orgId,
      courseId,
      chapterId,
      title,
      summary,
      sourceRef,
      actor.userId,
      kind,
      standardAnswer,
    ],
  );
  const found = await db.query<{
    id: string;
    course_id: string;
    chapter_id: string | null;
    title: string;
    summary: string;
    source_ref: string;
    status: KnowledgeStatus;
    order_index: number;
    kind: KnowledgePointKind;
    standard_answer: string;
    created_at: Date;
  }>('SELECT * FROM saas_knowledge_points WHERE id = $1 AND org_id = $2', [id, actor.orgId]);
  const row = found.rows[0];
  return {
    id: row.id,
    courseId: row.course_id,
    chapterId: row.chapter_id,
    title: row.title,
    summary: row.summary,
    sourceRef: row.source_ref,
    status: row.status,
    orderIndex: row.order_index,
    kind: row.kind,
    standardAnswer: row.standard_answer,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function listKnowledgePoints(
  db: SaasDb,
  actor: Actor,
  courseId: string,
): Promise<KnowledgePoint[]> {
  await manageableCourse(db, actor, courseId);
  const found = await db.query<{
    id: string;
    course_id: string;
    chapter_id: string | null;
    title: string;
    summary: string;
    source_ref: string;
    status: KnowledgeStatus;
    order_index: number;
    kind: KnowledgePointKind;
    standard_answer: string;
    created_at: Date;
  }>(
    `SELECT id, course_id, chapter_id, title, summary, source_ref, status, order_index, kind,
            standard_answer, created_at
       FROM saas_knowledge_points
      WHERE course_id = $1 AND org_id = $2
      ORDER BY order_index, created_at, id`,
    [courseId, actor.orgId],
  );
  return found.rows.map((row) => ({
    id: row.id,
    courseId: row.course_id,
    chapterId: row.chapter_id,
    title: row.title,
    summary: row.summary,
    sourceRef: row.source_ref,
    status: row.status,
    orderIndex: row.order_index,
    kind: row.kind,
    standardAnswer: row.standard_answer,
    createdAt: new Date(row.created_at).getTime(),
  }));
}

async function editablePoint(db: SaasDb, actor: Actor, pointId: string) {
  const found = await db.query<{ course_id: string }>(
    'SELECT course_id FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
    [pointId, actor.orgId],
  );
  const row = found.rows[0];
  if (!row) throw new SchoolError('not-found');
  await editableCourse(db, actor, row.course_id);
  return row.course_id;
}

export async function updateKnowledgePoint(
  db: SaasDb,
  actor: Actor,
  pointId: string,
  input: { title?: unknown; summary?: unknown; status?: unknown; standardAnswer?: unknown },
): Promise<void> {
  await editablePoint(db, actor, pointId);
  const title = input.title === undefined ? undefined : assertTitle(input.title);
  const summary =
    input.summary === undefined ? undefined : String(input.summary).trim().slice(0, 2000);
  const standardAnswer =
    input.standardAnswer === undefined
      ? undefined
      : String(input.standardAnswer).trim().slice(0, 5000);
  let status: KnowledgeStatus | undefined;
  if (input.status !== undefined) {
    if (input.status !== 'draft' && input.status !== 'approved')
      throw new SaasInputError('状态只能是 draft 或 approved');
    status = input.status;
  }
  // U06-e: a review is accountable. The actor, time and target land in the
  // audit trail; the node itself keeps updated_at for the change time.
  if (status === 'approved') {
    const current = await db.query<{ status: KnowledgeStatus }>(
      'SELECT status FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
      [pointId, actor.orgId],
    );
    if (current.rows[0]?.status !== 'approved') {
      await recordAuditEvent(db, {
        orgId: actor.orgId,
        actorId: actor.userId,
        action: 'knowledge.review',
        targetId: pointId,
        detail: { from: current.rows[0]?.status ?? 'draft' },
      });
    }
  }
  await db.query(
    `UPDATE saas_knowledge_points SET
       title = COALESCE($2, title),
       summary = COALESCE($3, summary),
       status = COALESCE($4, status),
       standard_answer = COALESCE($6, standard_answer),
       updated_at = now()
     WHERE id = $1 AND org_id = $5`,
    [pointId, title ?? null, summary ?? null, status ?? null, actor.orgId, standardAnswer ?? null],
  );
}

/** Deleting a point takes its relations with it; the schema cascades. */
export async function deleteKnowledgePoint(
  db: SaasDb,
  actor: Actor,
  pointId: string,
): Promise<void> {
  const courseId = await editablePoint(db, actor, pointId);
  const deleted = await db.query<{ id: string }>(
    'DELETE FROM saas_knowledge_points WHERE id = $1 AND org_id = $2 AND course_id = $3 RETURNING id',
    [pointId, actor.orgId, courseId],
  );
  if (!deleted.rows[0]) throw new SchoolError('not-found');
}

/**
 * Adding `from -> to` must not close a cycle in the directed kinds. Walk
 * forward from `to` over the same kind; if `from` is reachable, the new edge
 * makes it reachable from itself. `related` is symmetric, so any cycle there
 * is meaningless rather than wrong — it is exempt.
 */
async function wouldCloseCycle(
  db: SaasDb,
  orgId: string,
  courseId: string,
  fromId: string,
  toId: string,
  kind: KnowledgeEdgeKind,
): Promise<boolean> {
  if (kind === 'related') return false;
  const seen = new Set<string>([toId]);
  let frontier = [toId];
  while (frontier.length > 0) {
    const found = await db.query<{ to_id: string }>(
      `SELECT to_id FROM saas_knowledge_edges
        WHERE org_id = $1 AND course_id = $2 AND kind = $3 AND from_id = ANY($4::text[])`,
      [orgId, courseId, kind, frontier],
    );
    frontier = [];
    for (const row of found.rows) {
      if (row.to_id === fromId) return true;
      if (!seen.has(row.to_id)) {
        seen.add(row.to_id);
        frontier.push(row.to_id);
      }
    }
  }
  return false;
}

export async function addKnowledgeEdge(
  db: SaasDb,
  actor: Actor,
  input: { courseId: unknown; fromId: unknown; toId: unknown; kind: unknown },
): Promise<KnowledgeEdge> {
  const courseId = typeof input.courseId === 'string' ? input.courseId : '';
  await editableCourse(db, actor, courseId);
  if (typeof input.fromId !== 'string' || typeof input.toId !== 'string')
    throw new SaasInputError('请选择两个知识点');
  if (!KNOWLEDGE_EDGE_KINDS.includes(input.kind as KnowledgeEdgeKind))
    throw new SaasInputError('关系类型不支持');
  const kind = input.kind as KnowledgeEdgeKind;
  if (input.fromId === input.toId) throw new SaasInputError('知识点不能和自己建立关系');

  // Both ends must belong to this course in this organization. Checking here
  // rather than trusting the ids keeps a relation from reaching another
  // course's graph.
  const ends = await db.query<{ id: string }>(
    `SELECT id FROM saas_knowledge_points
      WHERE org_id = $1 AND course_id = $2 AND id = ANY($3::text[])`,
    [actor.orgId, courseId, [input.fromId, input.toId]],
  );
  if (ends.rows.length !== 2) throw new SchoolError('not-found');

  // U06-d: covers runs from an objective or a question to a knowledge point.
  // It is acyclic by construction (knowledge points never emit covers), so it
  // is exempt from the cycle walk like related.
  if (kind === 'covers') {
    const nodeKinds = await db.query<{ id: string; kind: KnowledgePointKind }>(
      'SELECT id, kind FROM saas_knowledge_points WHERE id = ANY($1::text[])',
      [[input.fromId, input.toId]],
    );
    const fromKind = nodeKinds.rows.find((row) => row.id === input.fromId)?.kind;
    const toKind = nodeKinds.rows.find((row) => row.id === input.toId)?.kind;
    if (fromKind === 'knowledge' || toKind !== 'knowledge') {
      throw new SaasInputError('covers 关系只能从目标或问题指向知识点');
    }
  }

  const duplicate = await db.query<{ id: string }>(
    `SELECT id FROM saas_knowledge_edges
      WHERE from_id = $1 AND to_id = $2 AND kind = $3`,
    [input.fromId, input.toId, kind],
  );
  if (duplicate.rows[0]) throw new SaasInputError('这条关系已经存在');
  // Cycle check runs after the duplicate check: a repeated edge is trivially
  // "reachable" and would otherwise be reported as a cycle. covers is exempt:
  // knowledge points never emit it, so a covers cycle cannot be built.
  if (
    kind !== 'covers' &&
    (await wouldCloseCycle(db, actor.orgId, courseId, input.fromId, input.toId, kind))
  ) {
    throw new SaasInputError('这条关系会形成环，请检查先修/包含方向');
  }

  const id = `ke_${randomUUID()}`;
  await db.query(
    `INSERT INTO saas_knowledge_edges (id, org_id, course_id, from_id, to_id, kind, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, actor.orgId, courseId, input.fromId, input.toId, kind, actor.userId],
  );
  return { id, courseId, fromId: input.fromId, toId: input.toId, kind, status: 'draft' };
}

export async function listKnowledgeEdges(
  db: SaasDb,
  actor: Actor,
  courseId: string,
): Promise<KnowledgeEdge[]> {
  await manageableCourse(db, actor, courseId);
  const found = await db.query<{
    id: string;
    course_id: string;
    from_id: string;
    to_id: string;
    kind: KnowledgeEdgeKind;
    status: KnowledgeStatus;
  }>(
    `SELECT id, course_id, from_id, to_id, kind, status
       FROM saas_knowledge_edges
      WHERE course_id = $1 AND org_id = $2
      ORDER BY created_at, id`,
    [courseId, actor.orgId],
  );
  return found.rows.map((row) => ({
    id: row.id,
    courseId: row.course_id,
    fromId: row.from_id,
    toId: row.to_id,
    kind: row.kind,
    status: row.status,
  }));
}

export interface MergeResult {
  mergedInto: string;
  edgesMoved: number;
  edgesDropped: number;
}

/**
 * U06-a: fold one knowledge point into another. The discarded id disappears;
 * every relation it held is re-aimed at the keeper, so a prerequisite chain
 * survives the merge instead of silently losing a link. Relations that would
 * become self-loops, or that duplicate a relation the keeper already has, are
 * dropped rather than allowed to violate the uniqueness constraint. The
 * conflict plan is computed against the full course edge list before any write,
 * so no constraint violation can abort the transaction halfway.
 *
 * Merged fields fill the keeper's blanks (summary, sourceRef, chapter) and the
 * display order takes the earlier of the two; `approved` wins over `draft`
 * because the teacher has just reviewed both sides in the merge dialog itself.
 * Every merge writes an audit event naming what was folded into what.
 */
export async function mergeKnowledgePoints(
  db: SaasDb,
  actor: Actor,
  input: { courseId: unknown; fromId: unknown; intoId: unknown },
): Promise<MergeResult> {
  const courseId = typeof input.courseId === 'string' ? input.courseId : '';
  await editableCourse(db, actor, courseId);
  const fromId = typeof input.fromId === 'string' ? input.fromId : '';
  const intoId = typeof input.intoId === 'string' ? input.intoId : '';
  if (!fromId || !intoId) throw new SaasInputError('请选择要合并的知识点');
  if (fromId === intoId) throw new SaasInputError('不能把知识点合并到它自己');

  const both = await db.query<{
    id: string;
    summary: string;
    source_ref: string;
    chapter_id: string | null;
    status: KnowledgeStatus;
    order_index: number;
  }>(
    `SELECT id, summary, source_ref, chapter_id, status, order_index
       FROM saas_knowledge_points
      WHERE org_id = $1 AND course_id = $2 AND id = ANY($3::text[])`,
    [actor.orgId, courseId, [fromId, intoId]],
  );
  if (both.rows.length !== 2) throw new SchoolError('not-found');
  const from = both.rows.find((row) => row.id === fromId)!;
  const fromKind = (
    await db.query<{ kind: KnowledgePointKind }>(
      'SELECT kind FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
      [fromId, actor.orgId],
    )
  ).rows[0]?.kind;
  const intoKind = (
    await db.query<{ kind: KnowledgePointKind }>(
      'SELECT kind FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
      [intoId, actor.orgId],
    )
  ).rows[0]?.kind;
  if (fromKind !== intoKind) throw new SaasInputError('只能合并同类型节点（知识点/目标/问题）');

  let edgesMoved = 0;
  let edgesDropped = 0;
  await db.transaction(async (tx) => {
    const edges = await tx.query<{
      id: string;
      from_id: string;
      to_id: string;
      kind: KnowledgeEdgeKind;
    }>(
      `SELECT id, from_id, to_id, kind FROM saas_knowledge_edges
        WHERE org_id = $1 AND course_id = $2`,
      [actor.orgId, courseId],
    );
    const kept = new Set<string>();
    const drops: string[] = [];
    const moves: { id: string; from_id: string; to_id: string }[] = [];
    const key = (from: string, to: string, kind: string) => `${from}|${to}|${kind}`;
    for (const edge of edges.rows) {
      if (edge.from_id !== fromId && edge.to_id !== fromId) {
        kept.add(key(edge.from_id, edge.to_id, edge.kind));
        continue;
      }
      const nextFrom = edge.from_id === fromId ? intoId : edge.from_id;
      const nextTo = edge.to_id === fromId ? intoId : edge.to_id;
      if (nextFrom === nextTo || kept.has(key(nextFrom, nextTo, edge.kind))) {
        drops.push(edge.id);
        edgesDropped += 1;
        continue;
      }
      kept.add(key(nextFrom, nextTo, edge.kind));
      moves.push({ id: edge.id, from_id: nextFrom, to_id: nextTo });
      edgesMoved += 1;
    }
    for (const id of drops) {
      await tx.query('DELETE FROM saas_knowledge_edges WHERE id = $1', [id]);
    }
    for (const move of moves) {
      await tx.query('UPDATE saas_knowledge_edges SET from_id = $2, to_id = $3 WHERE id = $1', [
        move.id,
        move.from_id,
        move.to_id,
      ]);
    }
    await tx.query(
      `UPDATE saas_knowledge_points SET
         summary = CASE WHEN summary = '' THEN $2 ELSE summary END,
         source_ref = CASE WHEN source_ref = '' THEN $3 ELSE source_ref END,
         chapter_id = COALESCE(chapter_id, $4),
         order_index = LEAST(order_index, $5),
         status = CASE WHEN status = 'approved' OR $6 = 'approved' THEN 'approved' ELSE status END,
         updated_at = now()
       WHERE id = $1 AND org_id = $7`,
      [
        intoId,
        from.summary,
        from.source_ref,
        from.chapter_id,
        from.order_index,
        from.status,
        actor.orgId,
      ],
    );
    // Cascades away the discarded point's remaining lesson links.
    await tx.query('DELETE FROM saas_knowledge_points WHERE id = $1 AND org_id = $2', [
      fromId,
      actor.orgId,
    ]);
    await recordAuditEvent(tx, {
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'knowledge.merge',
      targetId: intoId,
      detail: { merged: fromId, edgesMoved, edgesDropped },
    });
  });
  return { mergedInto: intoId, edgesMoved, edgesDropped };
}

export interface LessonKnowledgeMapping {
  stageId: string;
  courseId: string | null;
  chapterId: string | null;
  pointIds: string[];
}

async function lessonCourse(db: SaasDb, actor: Actor, stageId: string): Promise<string | null> {
  const found = await db.query<{ course_id: string | null }>(
    'SELECT course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
    [stageId, actor.orgId],
  );
  if (!found.rows[0]) throw new SchoolError('not-found');
  return found.rows[0].course_id;
}

/** U06-a: which chapter and knowledge points an existing lesson serves. */
export async function getLessonKnowledgeMapping(
  db: SaasDb,
  actor: Actor,
  stageId: string,
): Promise<LessonKnowledgeMapping> {
  const courseId = await lessonCourse(db, actor, stageId);
  if (courseId) await manageableCourse(db, actor, courseId);
  const links = await db.query<{ point_id: string }>(
    `SELECT lk.point_id FROM saas_lesson_knowledge lk
       JOIN saas_knowledge_points kp ON kp.id = lk.point_id
      WHERE lk.lesson_id = $1 AND lk.org_id = $2 AND kp.course_id = COALESCE($3, kp.course_id)
      ORDER BY kp.order_index, kp.id`,
    [stageId, actor.orgId, courseId],
  );
  const chapter = courseId
    ? await db.query<{ chapter_id: string | null }>(
        'SELECT chapter_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
        [stageId, actor.orgId],
      )
    : undefined;
  return {
    stageId,
    courseId,
    chapterId: chapter?.rows[0]?.chapter_id ?? null,
    pointIds: links.rows.map((row) => row.point_id),
  };
}

/**
 * U06-a: map an existing lesson to a chapter and a set of knowledge points in
 * one call. `pointIds` replaces the whole link set (the UI sends the complete
 * selection); `chapterId: null` clears the chapter. Both sides are verified to
 * belong to the lesson's course, so a mapping can never reach across courses.
 */
export async function setLessonKnowledgeMapping(
  db: SaasDb,
  actor: Actor,
  input: { stageId: unknown; chapterId?: unknown; pointIds?: unknown },
): Promise<LessonKnowledgeMapping> {
  const stageId = typeof input.stageId === 'string' ? input.stageId : '';
  if (!stageId) throw new SaasInputError('缺少课件');
  const courseId = await lessonCourse(db, actor, stageId);
  if (!courseId) throw new SaasInputError('该课件未关联课程，无法映射');
  await editableCourse(db, actor, courseId);

  let chapterId: string | null | undefined;
  if (input.chapterId !== undefined) {
    if (input.chapterId === null || input.chapterId === '') {
      chapterId = null;
    } else if (typeof input.chapterId === 'string') {
      const chapter = await db.query<{ id: string }>(
        'SELECT id FROM saas_course_chapters WHERE id = $1 AND course_id = $2',
        [input.chapterId, courseId],
      );
      if (!chapter.rows[0]) throw new SchoolError('not-found');
      chapterId = input.chapterId;
    } else {
      throw new SaasInputError('章节不正确');
    }
  }

  let pointIds: string[] | undefined;
  if (input.pointIds !== undefined) {
    if (!Array.isArray(input.pointIds)) throw new SaasInputError('知识点列表不正确');
    const requested = [
      ...new Set(input.pointIds.filter((id): id is string => typeof id === 'string')),
    ];
    if (requested.length > 0) {
      const owned = await db.query<{ id: string }>(
        `SELECT id FROM saas_knowledge_points
          WHERE org_id = $1 AND course_id = $2 AND id = ANY($3::text[])`,
        [actor.orgId, courseId, requested],
      );
      if (owned.rows.length !== requested.length) throw new SchoolError('not-found');
    }
    pointIds = requested;
  }

  await db.transaction(async (tx) => {
    if (chapterId !== undefined) {
      await tx.query(
        'UPDATE saas_lessons SET chapter_id = $2 WHERE stage_id = $1 AND org_id = $3',
        [stageId, chapterId, actor.orgId],
      );
    }
    if (pointIds !== undefined) {
      await tx.query('DELETE FROM saas_lesson_knowledge WHERE lesson_id = $1 AND org_id = $2', [
        stageId,
        actor.orgId,
      ]);
      for (const pointId of pointIds) {
        await tx.query(
          `INSERT INTO saas_lesson_knowledge (lesson_id, point_id, org_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [stageId, pointId, actor.orgId],
        );
      }
    }
  });
  return getLessonKnowledgeMapping(db, actor, stageId);
}

export interface PointResource {
  stageId: string;
  title: string;
}

/**
 * U06-c: the courseware linked to a knowledge point. Every row comes from
 * `saas_lesson_knowledge`, whose write path already guarantees the lesson and
 * the point share a course, so nothing here can cross courses. Opening one of
 * these lessons still goes through the classroom's own access check — this
 * list only says what is linked, not who may enter.
 */
export async function listPointResources(
  db: SaasDb,
  actor: Actor,
  pointId: string,
): Promise<PointResource[]> {
  const course = await editablePoint(db, actor, pointId);
  await manageableCourse(db, actor, course);
  const found = await db.query<{ stage_id: string; title: string }>(
    `SELECT l.stage_id, l.title FROM saas_lesson_knowledge lk
       JOIN saas_lessons l ON l.stage_id = lk.lesson_id
      WHERE lk.point_id = $1 AND lk.org_id = $2
      ORDER BY l.created_at, l.stage_id`,
    [pointId, actor.orgId],
  );
  return found.rows.map((row) => ({ stageId: row.stage_id, title: row.title }));
}

export interface KnowledgeGraphExport {
  points: {
    title: string;
    summary: string;
    sourceRef: string;
    status: KnowledgeStatus;
    orderIndex: number;
    kind: KnowledgePointKind;
    standardAnswer: string;
  }[];
  edges: { from: string; to: string; kind: KnowledgeEdgeKind; status: KnowledgeStatus }[];
}

/** U06-c: the whole graph of one course, referenced by point title. */
export async function exportKnowledgeGraph(
  db: SaasDb,
  actor: Actor,
  courseId: string,
): Promise<KnowledgeGraphExport> {
  await manageableCourse(db, actor, courseId);
  const points = await db.query<{
    title: string;
    summary: string;
    source_ref: string;
    status: KnowledgeStatus;
    order_index: number;
    kind: KnowledgePointKind;
    standard_answer: string;
  }>(
    `SELECT title, summary, source_ref, status, order_index, kind, standard_answer
       FROM saas_knowledge_points
      WHERE org_id = $1 AND course_id = $2
      ORDER BY order_index, created_at, id`,
    [actor.orgId, courseId],
  );
  const edges = await db.query<{
    from_title: string;
    to_title: string;
    kind: KnowledgeEdgeKind;
    status: KnowledgeStatus;
  }>(
    `SELECT pf.title AS from_title, pt.title AS to_title, e.kind, e.status
       FROM saas_knowledge_edges e
       JOIN saas_knowledge_points pf ON pf.id = e.from_id
       JOIN saas_knowledge_points pt ON pt.id = e.to_id
      WHERE e.org_id = $1 AND e.course_id = $2
      ORDER BY e.created_at, e.id`,
    [actor.orgId, courseId],
  );
  return {
    points: points.rows.map((row) => ({
      title: row.title,
      summary: row.summary,
      sourceRef: row.source_ref,
      status: row.status,
      orderIndex: row.order_index,
      kind: row.kind,
      standardAnswer: row.standard_answer,
    })),
    edges: edges.rows.map((row) => ({
      from: row.from_title,
      to: row.to_title,
      kind: row.kind,
      status: row.status,
    })),
  };
}

const MAX_IMPORT_POINTS = 200;
const MAX_IMPORT_EDGES = 500;

/**
 * U06-c: bring a previously exported graph (or a hand-authored one) into a
 * course. The count the caller sees afterwards always matches what this
 * reports: skipped points are exact-title duplicates in the course, skipped
 * edges are duplicates, self-loops, or edges whose endpoints never arrived.
 * Statuses travel with the file — it is a teacher-initiated import of teacher
 * content, not an AI suggestion, so `approved` stays approved.
 */
export async function importKnowledgeGraph(
  db: SaasDb,
  actor: Actor,
  input: { courseId: unknown; graph: unknown },
): Promise<{
  pointsCreated: number;
  pointsSkipped: number;
  edgesCreated: number;
  edgesSkipped: number;
}> {
  const courseId = typeof input.courseId === 'string' ? input.courseId : '';
  await editableCourse(db, actor, courseId);
  const record = (input.graph ?? {}) as Record<string, unknown>;
  const rawPoints = Array.isArray(record.points) ? record.points.slice(0, MAX_IMPORT_POINTS) : [];
  const rawEdges = Array.isArray(record.edges) ? record.edges.slice(0, MAX_IMPORT_EDGES) : [];

  interface ImportPoint {
    title: string;
    summary: string;
    sourceRef: string;
    status: KnowledgeStatus;
    kind: KnowledgePointKind;
    standardAnswer: string;
  }
  const points: ImportPoint[] = [];
  const seen = new Set<string>();
  for (const entry of rawPoints) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 120) : '';
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const status = row.status === 'approved' ? 'approved' : 'draft';
    const kind = (KNOWLEDGE_NODE_KINDS as readonly string[]).includes(String(row.kind))
      ? (row.kind as KnowledgePointKind)
      : 'knowledge';
    points.push({
      title,
      summary: typeof row.summary === 'string' ? row.summary.trim().slice(0, 2000) : '',
      sourceRef: typeof row.sourceRef === 'string' ? row.sourceRef.trim().slice(0, 500) : '',
      status,
      kind,
      standardAnswer:
        typeof row.standardAnswer === 'string' ? row.standardAnswer.trim().slice(0, 5000) : '',
    });
  }

  const cleanEdges: {
    from: string;
    to: string;
    kind: KnowledgeEdgeKind;
    status: KnowledgeStatus;
  }[] = [];
  const edgeSeen = new Set<string>();
  let edgesInvalid = 0;
  for (const entry of rawEdges) {
    if (!entry || typeof entry !== 'object') {
      edgesInvalid += 1;
      continue;
    }
    const row = entry as Record<string, unknown>;
    const from = typeof row.from === 'string' ? row.from.trim() : '';
    const to = typeof row.to === 'string' ? row.to.trim() : '';
    if (!from || !to || from.toLowerCase() === to.toLowerCase()) {
      edgesInvalid += 1;
      continue;
    }
    if (!seen.has(from.toLowerCase()) || !seen.has(to.toLowerCase())) {
      // An edge pointing outside the file (and outside the dedupe window) can
      // never be attached; counting it keeps the report honest.
      edgesInvalid += 1;
      continue;
    }
    const kind = (KNOWLEDGE_EDGE_KINDS as readonly string[]).includes(String(row.kind))
      ? (row.kind as KnowledgeEdgeKind)
      : 'related';
    const key = `${from.toLowerCase()}|${to.toLowerCase()}|${kind}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    cleanEdges.push({ from, to, kind, status: row.status === 'approved' ? 'approved' : 'draft' });
  }

  const existing = await db.query<{ id: string; title: string }>(
    'SELECT id, title FROM saas_knowledge_points WHERE org_id = $1 AND course_id = $2',
    [actor.orgId, courseId],
  );
  const idByTitle = new Map<string, string>();
  for (const row of existing.rows) idByTitle.set(row.title.toLowerCase(), row.id);

  let pointsCreated = 0;
  let pointsSkipped = 0;
  let edgesCreated = 0;
  let edgesSkipped = edgesInvalid;
  let nextOrder = Number(
    (
      await db.query<{ next: number | string | null }>(
        `SELECT COALESCE(max(order_index), 0) + 1 AS next FROM saas_knowledge_points
          WHERE org_id = $1 AND course_id = $2`,
        [actor.orgId, courseId],
      )
    ).rows[0]?.next ?? 1,
  );

  await db.transaction(async (tx) => {
    for (const point of points) {
      const key = point.title.toLowerCase();
      if (idByTitle.has(key)) {
        pointsSkipped += 1;
        continue;
      }
      const id = `kp_${randomUUID()}`;
      await tx.query(
        `INSERT INTO saas_knowledge_points
           (id, org_id, course_id, title, summary, source_ref, status, created_by, order_index,
            kind, standard_answer)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          actor.orgId,
          courseId,
          point.title,
          point.summary,
          point.sourceRef,
          point.status,
          actor.userId,
          nextOrder,
          point.kind,
          point.standardAnswer,
        ],
      );
      nextOrder += 1;
      idByTitle.set(key, id);
      pointsCreated += 1;
    }
    for (const edge of cleanEdges) {
      const fromId = idByTitle.get(edge.from.toLowerCase());
      const toId = idByTitle.get(edge.to.toLowerCase());
      if (!fromId || !toId || fromId === toId) {
        edgesSkipped += 1;
        continue;
      }
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO saas_knowledge_edges (id, org_id, course_id, from_id, to_id, kind, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (from_id, to_id, kind) DO NOTHING
         RETURNING id`,
        [
          `ke_${randomUUID()}`,
          actor.orgId,
          courseId,
          fromId,
          toId,
          edge.kind,
          edge.status,
          actor.userId,
        ],
      );
      if (inserted.rows[0]) edgesCreated += 1;
      else edgesSkipped += 1;
    }
  });
  return { pointsCreated, pointsSkipped, edgesCreated, edgesSkipped };
}

export interface ObjectiveCoverage {
  objectiveId: string;
  title: string;
  pointIds: string[];
}

export interface CourseCoverage {
  objectives: ObjectiveCoverage[];
  /** Knowledge points no objective aims at — the teaching gap. */
  uncoveredPointIds: string[];
}

/**
 * U06-d: which knowledge points each objective covers, and which points no
 * objective reaches. Coverage means a `covers` edge from the objective; an
 * objective with no edges covers nothing, and that is reported as-is rather
 * than hidden.
 */
export async function courseCoverage(
  db: SaasDb,
  actor: Actor,
  courseId: string,
): Promise<CourseCoverage> {
  await manageableCourse(db, actor, courseId);
  const nodes = await db.query<{ id: string; title: string; kind: KnowledgePointKind }>(
    `SELECT id, title, kind FROM saas_knowledge_points
      WHERE org_id = $1 AND course_id = $2 AND status = 'approved'
      ORDER BY order_index, created_at, id`,
    [actor.orgId, courseId],
  );
  const links = await db.query<{ from_id: string; to_id: string }>(
    `SELECT from_id, to_id FROM saas_knowledge_edges
      WHERE org_id = $1 AND course_id = $2 AND kind = 'covers'`,
    [actor.orgId, courseId],
  );
  const objectives = nodes.rows.filter((row) => row.kind === 'objective');
  const points = nodes.rows.filter((row) => row.kind === 'knowledge');
  const covered = new Map<string, string[]>();
  for (const objective of objectives) covered.set(objective.id, []);
  const linked = new Set<string>();
  for (const edge of links.rows) {
    if (covered.has(edge.from_id)) {
      covered.get(edge.from_id)!.push(edge.to_id);
      linked.add(edge.to_id);
    }
  }
  return {
    objectives: objectives.map((objective) => ({
      objectiveId: objective.id,
      title: objective.title,
      pointIds: covered.get(objective.id) ?? [],
    })),
    uncoveredPointIds: points.filter((point) => !linked.has(point.id)).map((point) => point.id),
  };
}

export interface SelfAssessment {
  id: string;
  questionId: string;
  userId: string;
  lessonId: string | null;
  dataOrigin: 'formal' | 'teacher_preview' | 'test_student';
  answer: string;
  standardAnswer: string;
  rating: SelfRating;
  createdAt: number;
}

/**
 * U06-d: compare one's own answer with the question's standard answer and
 * self-rate. Students may only assess questions that passed review; teacher
 * previews may assess anything, and every record carries its data origin so
 * preview answers can never masquerade as student evidence.
 */
export async function submitSelfAssessment(
  db: SaasDb,
  actor: Actor,
  input: { questionId: unknown; lessonId?: unknown; answer: unknown; rating: unknown },
): Promise<SelfAssessment> {
  const questionId = typeof input.questionId === 'string' ? input.questionId : '';
  const question = await db.query<{
    course_id: string;
    kind: KnowledgePointKind;
    status: KnowledgeStatus;
    standard_answer: string;
  }>(
    'SELECT course_id, kind, status, standard_answer FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
    [questionId, actor.orgId],
  );
  const row = question.rows[0];
  if (!row) throw new SchoolError('not-found');
  if (row.kind !== 'question') throw new SaasInputError('只有问题节点可以自评');
  const rating = (SELF_RATINGS as readonly string[]).includes(String(input.rating))
    ? (input.rating as SelfRating)
    : undefined;
  if (!rating) throw new SaasInputError('自评只能是 mastered、partial 或 not_yet');
  const answer = typeof input.answer === 'string' ? input.answer.trim().slice(0, 5000) : '';
  if (!answer) throw new SaasInputError('请填写你的答案');
  const lessonId = typeof input.lessonId === 'string' && input.lessonId ? input.lessonId : null;
  if (lessonId) {
    const lesson = await db.query<{ id: string }>(
      'SELECT stage_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
      [lessonId, actor.orgId],
    );
    if (!lesson.rows[0]) throw new SchoolError('not-found');
  }
  const { resolveDataOrigin } = await import('./data-origin');
  const dataOrigin = await resolveDataOrigin(db, actor);
  if (actor.role === 'student') {
    // A student's claim comes from enrollment, not from course-team rights:
    // only an actively enrolled student may self-assess, and only questions
    // that passed review. manageAbleCourse would reject every student, so it
    // is deliberately not used here.
    const enrolled = await db.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM saas_enrollments e JOIN saas_offerings o ON o.id = e.offering_id
         WHERE o.course_id = $1 AND e.student_id = $2 AND e.status = 'active'
       ) AS ok`,
      [row.course_id, actor.userId],
    );
    if (!enrolled.rows[0]?.ok) throw new SchoolError('forbidden');
    if (row.status !== 'approved') throw new SaasInputError('该问题尚未通过审查');
  } else {
    await manageableCourse(db, actor, row.course_id);
  }
  const id = `qa_${randomUUID()}`;
  await db.query(
    `INSERT INTO saas_question_self_assessments
       (id, org_id, question_id, user_id, lesson_id, data_origin, answer, standard_answer, rating)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      actor.orgId,
      questionId,
      actor.userId,
      lessonId,
      dataOrigin,
      answer,
      row.standard_answer,
      rating,
    ],
  );
  return {
    id,
    questionId,
    userId: actor.userId,
    lessonId,
    dataOrigin,
    answer,
    standardAnswer: row.standard_answer,
    rating,
    createdAt: Date.now(),
  };
}

/** U06-d: read a question's self-assessments. Any course reader may look. */
export async function listSelfAssessments(
  db: SaasDb,
  actor: Actor,
  questionId: string,
): Promise<SelfAssessment[]> {
  const owner = await db.query<{ course_id: string }>(
    'SELECT course_id FROM saas_knowledge_points WHERE id = $1 AND org_id = $2',
    [questionId, actor.orgId],
  );
  if (!owner.rows[0]) throw new SchoolError('not-found');
  await manageableCourse(db, actor, owner.rows[0].course_id);
  const found = await db.query<{
    id: string;
    question_id: string;
    user_id: string;
    lesson_id: string | null;
    data_origin: SelfAssessment['dataOrigin'];
    answer: string;
    standard_answer: string;
    rating: SelfRating;
    created_at: Date;
  }>(
    `SELECT id, question_id, user_id, lesson_id, data_origin, answer, standard_answer, rating, created_at
       FROM saas_question_self_assessments
      WHERE question_id = $1 AND org_id = $2
      ORDER BY created_at DESC, id`,
    [questionId, actor.orgId],
  );
  return found.rows.map((row) => ({
    id: row.id,
    questionId: row.question_id,
    userId: row.user_id,
    lessonId: row.lesson_id,
    dataOrigin: row.data_origin,
    answer: row.answer,
    standardAnswer: row.standard_answer,
    rating: row.rating,
    createdAt: new Date(row.created_at).getTime(),
  }));
}
