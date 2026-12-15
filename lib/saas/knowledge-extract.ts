import { jsonrepair } from 'jsonrepair';

import { SaasInputError, type SaasDb } from './accounts';
import { manageableCourse } from './courses';
import { SchoolError } from './school';

// U06-b step 1: turn whatever the model wrote into a shape the database can
// accept. Pure, so it can be tested without a model or a database.
export interface ExtractedPoint {
  title: string;
  summary: string;
  sourceRef: string;
}
export interface ExtractedEdge {
  from: string;
  to: string;
  kind: 'prerequisite' | 'contains' | 'related';
}
export interface Extraction {
  points: ExtractedPoint[];
  edges: ExtractedEdge[];
}

const MAX_POINTS = 30;
const MAX_EDGES = 60;
const KINDS = ['prerequisite', 'contains', 'related'] as const;

function stripFence(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : raw).trim();
}

export function parseKnowledgeExtraction(raw: string): Extraction {
  const body = stripFence(raw);
  if (!body) return { points: [], edges: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = JSON.parse(jsonrepair(body));
  }
  const record = (parsed ?? {}) as Record<string, unknown>;
  const rawPoints = Array.isArray(record.points) ? record.points : [];
  const seen = new Set<string>();
  const points: ExtractedPoint[] = [];
  for (const entry of rawPoints) {
    if (points.length >= MAX_POINTS) break;
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 120) : '';
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    points.push({
      title,
      summary: typeof row.summary === 'string' ? row.summary.trim().slice(0, 2000) : '',
      sourceRef: typeof row.sourceRef === 'string' ? row.sourceRef.trim().slice(0, 500) : '',
    });
  }
  const titles = new Set(points.map((point) => point.title.toLowerCase()));
  const rawEdges = Array.isArray(record.edges) ? record.edges : [];
  const edges: ExtractedEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const entry of rawEdges) {
    if (edges.length >= MAX_EDGES) break;
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const from = typeof row.from === 'string' ? row.from.trim().toLowerCase() : '';
    const to = typeof row.to === 'string' ? row.to.trim().toLowerCase() : '';
    if (!from || !to || from === to) continue;
    if (!titles.has(from) || !titles.has(to)) continue;
    const kind = (KINDS as readonly string[]).includes(String(row.kind))
      ? (row.kind as ExtractedEdge['kind'])
      : 'prerequisite';
    const key = `${from}|${to}|${kind}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ from, to, kind });
  }
  return { points, edges };
}

export type KnowledgeGenerator = (prompt: string) => Promise<string>;

const MIN_TEXT = 20;
const MAX_TEXT = 20000;

/** The instruction the model gets. Structure first, JSON only. */
export function buildKnowledgePrompt(text: string): string {
  return [
    '从下面的课程资料中提取知识点，以及它们之间的关系。',
    `最多 ${MAX_POINTS} 个知识点、` + `${MAX_EDGES} 条关系。`,
    '只输出 JSON，形如：{"points":[{"title":"…","summary":"…","sourceRef":"资料中的页/段"}],"edges":[{"from":"…","to":"…","kind":"prerequisite|contains|related"}]}',
    '顺序：points 数组必须按教学顺序排列 —— 从基础到进阶，并尽量跟随资料中术语首次出现的先后。不要把同一主题的点分散在数组两端。',
    '规则：title 用资料里出现的术语，不要改写成句子；资料里没有依据的关系不要编造；sourceRef 只写资料中能定位的位置。',
    '资料：',
    text,
  ].join('\n');
}

/**
 * U06-e: the ideological variant. Candidates are suggestions about which
 * value-oriented themes a chapter can carry — the model proposes, the teacher
 * disposes. sourceRef is the mapping anchor back into the material.
 */
export function buildIdeologicalPrompt(text: string): string {
  return [
    '从下面的课程资料中提炼可融入的思政元素（如科学精神、家国情怀、职业道德、工程伦理、团队协作、文化自信等）。',
    `最多 ${MAX_POINTS} 个思政点，不需要 edges，输出空数组即可。`,
    '只输出 JSON，形如：{"points":[{"title":"…","summary":"…","sourceRef":"资料中的页/段"}],"edges":[]}',
    '顺序：按与资料的贴合程度从强到弱排列。',
    '规则：title 用短语句概括思政主题；summary 说明它如何与资料中的内容自然结合，不要空喊口号；sourceRef 指向资料中能支撑该元素的位置；资料里找不到依据的元素不要编造。',
    '资料：',
    text,
  ].join('\n');
}

/**
 * U06-b step 2: write the model's candidates into the graph as drafts.
 *
 * The generator is injected so the database path can be tested without a
 * model, and a real model run can be swapped in without touching this code.
 * Nothing here can create an `approved` row: review stays a human act.
 */
export async function extractKnowledgePoints(
  db: SaasDb,
  actor: { userId: string; orgId: string; role?: 'org_admin' | 'teacher' | 'student' },
  input: {
    courseId: unknown;
    text: unknown;
    generate: KnowledgeGenerator;
    /** U06-e: 'ideological' switches to the ideological-elements prompt. */
    kind?: unknown;
  },
): Promise<{ created: number; edges: number; skipped: number }> {
  const courseId = typeof input.courseId === 'string' ? input.courseId : '';
  const course = await manageableCourse(db, actor, courseId);
  if (course.role === 'assistant') throw new SchoolError('forbidden');
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (text.length < MIN_TEXT) throw new SaasInputError(`资料至少 ${MIN_TEXT} 个字符`);
  if (text.length > MAX_TEXT) throw new SaasInputError(`资料最多 ${MAX_TEXT} 个字符`);

  const raw = await input.generate(
    input.kind === 'ideological' ? buildIdeologicalPrompt(text) : buildKnowledgePrompt(text),
  );
  const extraction = parseKnowledgeExtraction(raw);
  if (extraction.points.length === 0) return { created: 0, edges: 0, skipped: 0 };

  const existing = await db.query<{ id: string; title: string }>(
    'SELECT id, title FROM saas_knowledge_points WHERE org_id = $1 AND course_id = $2',
    [actor.orgId, courseId],
  );
  const idByTitle = new Map<string, string>();
  for (const row of existing.rows) idByTitle.set(row.title.toLowerCase(), row.id);

  let created = 0;
  let skipped = 0;
  let edges = 0;
  await db.transaction(async (tx) => {
    // Keep the order the model proposed: it is the extraction's teaching order,
    // and a saved index means the list does not fall back to a random UUID sort.
    const start = await tx.query<{ next: number | string | null }>(
      `SELECT COALESCE(max(order_index), 0) + 1 AS next
         FROM saas_knowledge_points WHERE org_id = $1 AND course_id = $2`,
      [actor.orgId, courseId],
    );
    let nextOrder = Number(start.rows[0]?.next ?? 1);
    for (const point of extraction.points) {
      const key = point.title.toLowerCase();
      if (idByTitle.has(key)) {
        skipped += 1;
        continue;
      }
      const id = `kp_${crypto.randomUUID()}`;
      await tx.query(
        `INSERT INTO saas_knowledge_points
           (id, org_id, course_id, title, summary, source_ref, created_by, order_index, kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          actor.orgId,
          courseId,
          point.title,
          point.summary,
          point.sourceRef,
          actor.userId,
          nextOrder,
          input.kind === 'ideological' ? 'ideological' : 'knowledge',
        ],
      );
      nextOrder += 1;
      idByTitle.set(key, id);
      created += 1;
    }
    for (const edge of extraction.edges) {
      const fromId = idByTitle.get(edge.from);
      const toId = idByTitle.get(edge.to);
      if (!fromId || !toId || fromId === toId) continue;
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO saas_knowledge_edges (id, org_id, course_id, from_id, to_id, kind, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (from_id, to_id, kind) DO NOTHING
         RETURNING id`,
        [`ke_${crypto.randomUUID()}`, actor.orgId, courseId, fromId, toId, edge.kind, actor.userId],
      );
      if (inserted.rows[0]) edges += 1;
    }
  });
  return { created, edges, skipped };
}
