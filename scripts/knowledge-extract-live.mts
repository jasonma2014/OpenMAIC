/**
 * U06-b live check: run real extraction on a real text file, against a
 * throwaway Postgres-compatible database (PGlite), and print what the model
 * actually produced.
 *
 * Why a script and not a test: this spends money and is non-deterministic, so
 * it must never run in CI. The deterministic paths stay in tests/saas.
 *
 *   pnpm exec tsx scripts/knowledge-extract-live.mts docs/fixtures/webgis/webgis-lecture.txt
 *
 * Requires DEFAULT_MODEL (or a MODEL_ROUTED `knowledge-extract` route) and the
 * matching provider key in .env.local. Never writes to the real database.
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { SaasDb, SaasQueryResult } from '@/lib/saas/accounts';
import type { PGlite as PGliteClient } from '@electric-sql/pglite';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');

function loadEnvLocal() {
  const path = resolve(repo, '.env.local');
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^['"]|['"]$/g, '');
  }
}

loadEnvLocal();

// Env must be in place before the provider stack is imported, so everything
// else is loaded dynamically.
const { PGlite } = await import('@electric-sql/pglite');
const { ensureSaasSchema } = await import('@/lib/saas/accounts');
const { schoolRepository } = await import('@/lib/saas/school-store');
const { registerEmailAccount, createSchool } = await import('@/lib/saas/school');
const { createCourse } = await import('@/lib/saas/courses');
const { extractKnowledgePoints } = await import('@/lib/saas/knowledge-extract');
const { createKnowledgeGenerator } = await import('@/lib/saas/knowledge-generator');
const { listKnowledgeEdges, listKnowledgePoints } = await import('@/lib/saas/knowledge');

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('usage: tsx scripts/knowledge-extract-live.mts <material.txt>');
  process.exit(2);
}
const text = readFileSync(resolve(process.cwd(), inputPath), 'utf8').trim();
console.log(`material: ${inputPath} (${text.length} chars)`);

const database = new PGlite();

/** Bridge PGlite's query shape onto the SaasDb seam; scratch DB only. */
function adapt(connection: Pick<PGliteClient, 'query'>): SaasDb {
  const wrap = (c: Pick<PGliteClient, 'query'>): SaasDb => ({
    query: <T,>(sql: string, params?: readonly unknown[]) =>
      c.query<T>(sql, params ? [...params] : []) as Promise<SaasQueryResult<T>>,
    transaction: <T,>(fn: (tx: SaasDb) => Promise<T>) =>
      (c === database ? database.transaction((tx) => fn(wrap(tx))) : fn(wrap(c))) as Promise<T>,
  });
  return wrap(connection);
}

const db = adapt(database);

await ensureSaasSchema(db);
const schools = schoolRepository(db);
const admin = await registerEmailAccount({
  schools,
  email: 'live-admin@school.test',
  password: 'classroom-pass',
  name: '验收管理员',
  kind: 'teacher',
});
const org = await createSchool({
  schools,
  userId: admin.id,
  orgName: '真实模型验收',
  now: Date.now(),
  signupCredit: 0,
});
const teacher: { userId: string; orgId: string; role: 'teacher' } = {
  userId: admin.id,
  orgId: org.id,
  role: 'teacher',
};
const course = await createCourse(db, teacher, {
  title: 'WEBGIS',
  grade: '本科',
  subject: '地理',
  chapters: ['一'],
});

const started = Date.now();
const result = await extractKnowledgePoints(db, teacher, {
  courseId: course.id,
  text,
  generate: createKnowledgeGenerator(),
});
const elapsedMs = Date.now() - started;

const points = await listKnowledgePoints(db, teacher, course.id);
const edges = await listKnowledgeEdges(db, teacher, course.id);
const titleById = new Map(points.map((point) => [point.id, point.title]));

console.log(`\nmodel run: ${elapsedMs} ms`);
console.log(
  `created: ${result.created} points / ${result.edges} edges, skipped: ${result.skipped}`,
);
console.log('\npoints in saved order:');
for (const point of points) {
  console.log(
    `  ${point.orderIndex}. [${point.status}] ${point.title} — ${point.summary.slice(0, 60)}`,
  );
}
console.log('\nedges:');
for (const edge of edges) {
  console.log(
    `  ${titleById.get(edge.fromId) ?? edge.fromId} -[${edge.kind}]-> ${titleById.get(edge.toId) ?? edge.toId}`,
  );
}

const artifact = {
  ranAt: new Date().toISOString(),
  material: { path: inputPath, chars: text.length },
  model: process.env.DEFAULT_MODEL ?? '(see MODEL_ROUTES)',
  elapsedMs,
  result,
  points: points.map((point) => ({
    orderIndex: point.orderIndex,
    title: point.title,
    summary: point.summary,
    sourceRef: point.sourceRef,
    status: point.status,
  })),
  edges: edges.map((edge) => ({
    from: titleById.get(edge.fromId) ?? edge.fromId,
    to: titleById.get(edge.toId) ?? edge.toId,
    kind: edge.kind,
  })),
};
const outPath = resolve(repo, 'docs/evidence/u06b-live-extraction.json');
writeFileSync(outPath, JSON.stringify(artifact, null, 2) + '\n');
console.log(`\nwrote ${outPath}`);

await database.close();
