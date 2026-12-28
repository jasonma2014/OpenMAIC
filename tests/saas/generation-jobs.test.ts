import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ensureSaasSchema, SaasInputError, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup } from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import {
  InsufficientCredits,
  claimSchoolGenerationJob,
  nextQueuedSchoolGenerationJob,
  reclaimExpiredSchoolGenerationJobs,
  startSchoolGeneration,
  readSchoolGeneration,
  runSchoolGeneration,
} from '@/lib/saas/generation-jobs';
import { latestLessonBrief } from '@/lib/saas/lesson-brief';
import { loadDesk, startAccountSession } from '@/lib/saas/desk';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);
let actor: { userId: string; orgId: string };
let stageId: string;
beforeAll(async () => {
  await ensureSaasSchema(db);
  const schools = schoolRepository(db);
  const user = await registerEmailAccount({
    schools,
    email: 'jobs@school.test',
    password: 'classroom-pass',
    name: '老师',
    kind: 'teacher',
  });
  const org = await createSchool({
    schools,
    userId: user.id,
    orgName: '任务学校',
    now: Date.now(),
    signupCredit: 50_000,
  });
  actor = { userId: user.id, orgId: org.id };
  const group = await createClassGroup({
    schools,
    actorUserId: user.id,
    orgId: org.id,
    name: '一年级',
    adminUserId: user.id,
  });
  stageId = (await prepareLesson(db, { ...actor, classGroupId: group.id, title: '认识数字' }))
    .stageId;
});
afterAll(() => database.close());

const ready = {
  requirement: '认识数字',
  lessonBrief: {
    grade: '一年级',
    textbook: '数学',
    periods: '1课时',
    objectives: '能认出1到10',
    baseline: '会数数',
  },
};

it('refuses to generate until the grade and objective are filled in', async () => {
  await expect(
    startSchoolGeneration(db, actor, stageId, { requirement: '认识数字' }),
  ).rejects.toBeInstanceOf(SaasInputError);
});

it('starts one durable generation per lesson and can read its progress after leaving the page', async () => {
  const requests = await Promise.all(
    [1, 2].map(() => startSchoolGeneration(db, actor, stageId, ready)),
  );
  expect(requests.map((request) => request.created).sort()).toEqual([false, true]);
  let runs = 0;
  const produce = async (
    _input: unknown,
    progress: (value: {
      step: string;
      scenesGenerated: number;
      totalScenes: number;
      progress: number;
    }) => Promise<void>,
  ) => {
    runs++;
    await progress({ step: 'generating_scenes', scenesGenerated: 2, totalScenes: 5, progress: 45 });
    const observed = await readSchoolGeneration(db, actor, stageId);
    expect(observed).toMatchObject({
      status: 'running',
      step: 'generating_scenes',
      scenesGenerated: 2,
      totalScenes: 5,
    });
  };
  await Promise.all([
    runSchoolGeneration(db, stageId, produce),
    runSchoolGeneration(db, stageId, produce),
  ]);
  expect(runs).toBe(1);
  expect(await readSchoolGeneration(db, actor, stageId)).toMatchObject({
    status: 'succeeded',
    step: 'completed',
    progress: 100,
  });
  expect(await latestLessonBrief(db, actor.orgId)).toEqual(ready.lessonBrief);
  expect(
    (await startSchoolGeneration(db, actor, stageId, { ...ready, requirement: '重复点击' }))
      .created,
  ).toBe(false);
  await expect(
    readSchoolGeneration(db, { ...actor, orgId: 'another-school' }, stageId),
  ).rejects.toMatchObject({ reason: 'forbidden' });
});

it('lists the saved generation on the teacher school desk so it can be reopened', async () => {
  const token = await startAccountSession(db, actor.userId, actor.orgId);
  const desk = await loadDesk(db, token);
  expect(desk?.generations).toEqual([
    expect.objectContaining({ stageId, title: '认识数字', status: 'succeeded' }),
  ]);
});

async function startJobFor(title: string): Promise<string> {
  const token = await startAccountSession(db, actor.userId, actor.orgId);
  const desk = await loadDesk(db, token);
  const classGroupId = desk!.classes[0].id;
  const lesson = await prepareLesson(db, { ...actor, classGroupId, title });
  await startSchoolGeneration(db, actor, lesson.stageId, ready);
  return lesson.stageId;
}

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the executor');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('refuses to hand a job to a second executor while the lease is live', async () => {
  const lessonId = await startJobFor('独占中的课');
  expect((await claimSchoolGenerationJob(db, lessonId))?.attempt).toBe(1);
  expect(await claimSchoolGenerationJob(db, lessonId)).toBeNull();
});

it('reclaims a lease left behind by a crashed executor', async () => {
  const lessonId = await startJobFor('崩溃后回收的课');
  expect((await claimSchoolGenerationJob(db, lessonId))?.attempt).toBe(1);
  await db.query(
    "UPDATE saas_generation_jobs SET lease_expires_at = now() - interval '1 second' WHERE stage_id = $1",
    [lessonId],
  );
  expect(await reclaimExpiredSchoolGenerationJobs(db)).toBeGreaterThanOrEqual(1);
  expect(await readSchoolGeneration(db, actor, lessonId)).toMatchObject({
    status: 'queued',
    step: 'retrying',
    attempts: 1,
  });
  expect((await claimSchoolGenerationJob(db, lessonId))?.attempt).toBe(2);
});

it('drops the result of a lease that a second executor took over', async () => {
  const lessonId = await startJobFor('被接管的课');
  let firstProducing = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = runSchoolGeneration(db, lessonId, async (_input, progress) => {
    firstProducing = true;
    await progress({ step: 'generating_scenes', progress: 40, scenesGenerated: 1 });
    await gate;
  });
  await waitUntil(() => firstProducing);
  await db.query(
    "UPDATE saas_generation_jobs SET lease_expires_at = now() - interval '1 second' WHERE stage_id = $1",
    [lessonId],
  );
  let secondRan = false;
  await runSchoolGeneration(db, lessonId, async () => {
    secondRan = true;
  });
  expect(secondRan).toBe(true);
  release();
  await first;
  expect(await readSchoolGeneration(db, actor, lessonId)).toMatchObject({
    status: 'succeeded',
    attempts: 2,
    step: 'completed',
  });
});

it('requeues an interrupted attempt and fails explicitly when retries run out', async () => {
  const lessonId = await startJobFor('会失败的课');
  process.env.SAAS_GENERATION_MAX_ATTEMPTS = '2';
  try {
    await runSchoolGeneration(db, lessonId, async () => {
      throw new Error('provider down');
    });
    const retried = await readSchoolGeneration(db, actor, lessonId);
    expect(retried).toMatchObject({ status: 'queued', step: 'retrying', attempts: 1 });
    expect(retried?.error).toBeUndefined();
    await runSchoolGeneration(db, lessonId, async () => {
      throw new Error('provider down');
    });
    const failed = await readSchoolGeneration(db, actor, lessonId);
    expect(failed).toMatchObject({ status: 'failed', step: 'failed', attempts: 2 });
    expect(failed?.error).toContain('已尝试 2 次');
    let ranAgain = false;
    await runSchoolGeneration(db, lessonId, async () => {
      ranAgain = true;
    });
    expect(ranAgain).toBe(false);
  } finally {
    delete process.env.SAAS_GENERATION_MAX_ATTEMPTS;
  }
});

it('stops a wrapped quota failure on the first attempt and keeps the private draft for manual recovery', async () => {
  const lessonId = await startJobFor('免费额度耗尽');
  const draft = { plan: { languageDirective: 'Chinese', outlines: [] }, nextIndex: 0, scenes: [] };
  const error = Object.assign(new Error('HTTP 429'), {
    isRetryable: true,
    data: { error: { code: 'insufficient_quota' } },
  });
  await runSchoolGeneration(db, lessonId, async (_input, _progress, control) => {
    await control.saveCheckpoint({ draft });
    throw new Error('Model call failed', { cause: error });
  });
  const job = await readSchoolGeneration(db, actor, lessonId);
  expect(job).toMatchObject({
    status: 'failed',
    attempts: 1,
    failureKind: 'model_quota',
    savedOutline: true,
    error: expect.stringContaining('额度已用完'),
  });
  expect(job).not.toHaveProperty('draft');
  const produce = vi.fn(
    async (_input: unknown, _progress: unknown, control: { checkpoint: unknown }) => {
      expect(control.checkpoint).toEqual({ draft });
    },
  );
  await expect(runSchoolGeneration(db, lessonId, produce)).resolves.toBe(false);
  await expect(runSchoolGeneration(db, lessonId, produce, 1)).resolves.toBe(true);
  expect(produce).toHaveBeenCalledTimes(1);
  expect(await readSchoolGeneration(db, actor, lessonId)).not.toHaveProperty('failureKind');
});

it('stops automatic retries when PostgreSQL storage is full', async () => {
  const lessonId = await startJobFor('数据库容量不足');
  const produce = () =>
    Promise.reject(Object.assign(new Error('could not extend file'), { code: '53100' }));

  await runSchoolGeneration(db, lessonId, produce);
  expect(await readSchoolGeneration(db, actor, lessonId)).toMatchObject({
    status: 'failed',
    attempts: 1,
    error: expect.stringContaining('数据库存储空间不足'),
  });
  await expect(runSchoolGeneration(db, lessonId, produce)).resolves.toBe(false);
  const manualRetry = vi.fn(async () => {
    throw new Error('still cannot save');
  });
  await Promise.all([
    runSchoolGeneration(db, lessonId, manualRetry, 1),
    runSchoolGeneration(db, lessonId, manualRetry, 1),
  ]);
  expect(manualRetry).toHaveBeenCalledTimes(1);
  expect(await readSchoolGeneration(db, actor, lessonId)).toMatchObject({
    status: 'failed',
    attempts: 2,
  });
  await expect(runSchoolGeneration(db, lessonId, manualRetry, 1)).resolves.toBe(false);
});

it('never hands out or blocks on a queued job that already spent its retries', async () => {
  const lessonId = await startJobFor('重试已用尽的课');
  process.env.SAAS_GENERATION_MAX_ATTEMPTS = '1';
  try {
    await db.query('UPDATE saas_generation_jobs SET attempts = 1 WHERE stage_id = $1', [lessonId]);
    expect((await nextQueuedSchoolGenerationJob(db))?.stageId).not.toBe(lessonId);
    expect(await claimSchoolGenerationJob(db, lessonId)).toBeNull();
    await reclaimExpiredSchoolGenerationJobs(db);
    expect(await readSchoolGeneration(db, actor, lessonId)).toMatchObject({
      status: 'failed',
      attempts: 1,
    });
  } finally {
    delete process.env.SAAS_GENERATION_MAX_ATTEMPTS;
  }
});

it('reserves once per job, rolls back when short and releases failed attempts before a manual retry', async () => {
  const balance = async () =>
    Number(
      (
        await db.query<{ b: string }>(
          'SELECT balance_milli_yuan AS b FROM saas_wallets WHERE org_id=$1',
          [actor.orgId],
        )
      ).rows[0].b,
    );
  const starting = await balance();
  const token = await startAccountSession(db, actor.userId, actor.orgId);
  const desk = await loadDesk(db, token);
  const lesson = await prepareLesson(db, {
    ...actor,
    classGroupId: desk!.classes[0].id,
    title: '授权与封顶',
  });
  const id = lesson.stageId;
  await db.query('UPDATE saas_wallets SET balance_milli_yuan=3199 WHERE org_id=$1', [actor.orgId]);
  await expect(startSchoolGeneration(db, actor, id, ready)).rejects.toThrow(InsufficientCredits);
  expect(await balance()).toBe(3199);
  expect(await readSchoolGeneration(db, actor, id)).toBeNull();
  await db.query('UPDATE saas_wallets SET balance_milli_yuan=3200 WHERE org_id=$1', [actor.orgId]);
  await Promise.all([1, 2].map(() => startSchoolGeneration(db, actor, id, ready)));
  expect(await balance()).toBe(0);
  const broken = async () => {
    throw Object.assign(new Error('database full'), { code: '53100' });
  };
  await runSchoolGeneration(db, id, broken);
  expect(await balance()).toBe(3200);
  expect((await readSchoolGeneration(db, actor, id))?.credits).toMatchObject({
    state: 'released',
    actual: 0,
  });
  await db.query('UPDATE saas_wallets SET balance_milli_yuan=0 WHERE org_id=$1', [actor.orgId]);
  await expect(claimSchoolGenerationJob(db, id, 1)).rejects.toThrow(InsufficientCredits);
  expect((await readSchoolGeneration(db, actor, id))?.status).toBe('failed');
  await db.query('UPDATE saas_wallets SET balance_milli_yuan=3200 WHERE org_id=$1', [actor.orgId]);
  const lease = await claimSchoolGenerationJob(db, id, 1);
  expect(await claimSchoolGenerationJob(db, id, 1)).toBeNull();
  expect(await balance()).toBe(0);
  await runSchoolGeneration(
    db,
    id,
    async (_, __, control) => {
      await control.saveCheckpoint({
        generated: {
          stage: { id, name: '课件', createdAt: 1, updatedAt: 2 },
          scenes: Array.from({ length: 20 }, (_, i) => ({
            id: id + i,
            type: 'quiz',
            stageId: id,
            title: '练习',
            order: i,
            content: { type: 'quiz', questions: [] },
          })),
        },
      });
    },
    lease!,
  );
  expect((await readSchoolGeneration(db, actor, id))?.credits).toMatchObject({
    state: 'settled',
    subtotal: 40,
    actual: 32,
  });
  expect(await balance()).toBe(0);
  expect(await runSchoolGeneration(db, id, broken)).toBe(false);
  const ledger = await db.query<{ amount: string }>(
    'SELECT retail_milli_yuan AS amount FROM saas_ledger WHERE stage_id=$1',
    [id],
  );
  expect(ledger.rows.map((r) => Number(r.amount))).toEqual([3200]);
  await db.query('UPDATE saas_wallets SET balance_milli_yuan=$2 WHERE org_id=$1', [
    actor.orgId,
    starting,
  ]);
});
