import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import { PgAssetStore, ensureAssetSchema } from '@openmaic/storage/asset/pg';
import { PgAssetByteStore } from '@openmaic/storage/asset/pg-bytes';
import { ensureStageMetaSchema, readStageMeta } from '@/lib/persistence/stage-meta';
import {
  createOwnerBoundDocumentStore,
  type DocumentMutationFence,
} from '@/lib/persistence/owner-bound-document-store';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppScene } from '@/lib/types/stage';
import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { schoolRepository } from '@/lib/saas/school-store';
import { registerEmailAccount, createSchool, createClassGroup } from '@/lib/saas/school';
import { prepareLesson } from '@/lib/saas/lessons';
import { startSchoolGeneration, readSchoolGeneration } from '@/lib/saas/generation-jobs';
import { generateSchoolLesson } from '@/lib/saas/generation-runner';
import { billRecordedUsage } from '@/lib/saas/billing';
import { currentSaasOrgId } from '@/lib/saas/context';

const mocks = vi.hoisted(() => ({
  dir: '',
  db: null as SaasDb | null,
  provider: {},
  getStore: vi.fn(),
  generate: vi.fn(),
}));
vi.mock('@/lib/server/classroom-generation', () => ({ generateClassroom: mocks.generate }));
vi.mock('@/lib/server/classroom-storage', () => ({
  get CLASSROOMS_DIR() {
    return mocks.dir;
  },
}));
vi.mock('@/lib/saas/db', () => ({ openSaasDb: async () => mocks.db }));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => mocks.provider,
}));
vi.mock('@/lib/server/agent-runtime/owner-scoped-documents', () => ({
  getOwnerScopedDocumentStore: mocks.getStore,
}));

const database = new PGlite();
const db: SaasDb = {
  query: (sql, params) => database.query(sql, params ? [...params] : []),
  transaction: (fn) => fn(db),
};
beforeAll(async () => {
  mocks.db = db;
  mocks.dir = await mkdtemp(path.join(tmpdir(), 'mingke-generation-'));
  await ensureSaasSchema(db);
  await ensureDocumentSchema(database);
  await ensureStageMetaSchema(database);
  await ensureAssetSchema(database);
});
afterAll(async () => {
  await database.close();
  await rm(mocks.dir, { recursive: true, force: true });
});

function makeStore(ownerId: string, mutationFence?: DocumentMutationFence) {
  return createOwnerBoundDocumentStore<AppScene>({
    pool: {
      connect: async () => ({ query: (sql, params) => database.query(sql, params), release() {} }),
    },
    ownerId,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    mutationFence,
  });
}

it('persists a playable school lesson and imports its narration once across repeated starts', async () => {
  const schools = schoolRepository(db);
  const user = await registerEmailAccount({
    schools,
    email: 'runner@school.test',
    password: 'classroom-pass',
    name: '老师',
    kind: 'teacher',
  });
  const school = await createSchool({
    schools,
    userId: user.id,
    orgName: '后台生成学校',
    now: Date.now(),
    signupCredit: 50_000,
  });
  const actor = { orgId: school.id, userId: user.id };
  const group = await createClassGroup({
    schools,
    actorUserId: user.id,
    orgId: school.id,
    name: '一班',
    adminUserId: user.id,
  });
  const lesson = await prepareLesson(db, { ...actor, classGroupId: group.id, title: '分数' });
  const store = makeStore(school.id);
  const assets = new PgAssetStore(database, {
    byteStore: new PgAssetByteStore(database),
    withTransaction: (fn) => database.transaction(fn),
  });
  mocks.getStore.mockImplementation(async (ownerId, fence) => makeStore(ownerId, fence));
  mocks.provider = { assetStore: assets };
  const mediaClassroomId = 'attempt-media';
  await mkdir(path.join(mocks.dir, mediaClassroomId, 'audio'), { recursive: true });
  await writeFile(path.join(mocks.dir, mediaClassroomId, 'audio', 'speech.mp3'), 'audio');
  mocks.generate.mockImplementation(async (_input, options) => {
    expect(currentSaasOrgId()).toBe(school.id);
    expect(options.stageId).toBe(lesson.stageId);
    const usage = {
      id: 'speech-a',
      createdAt: 1,
      kind: 'tts' as const,
      quantity: 12000,
      source: 'classroom',
      providerId: 'stub',
      modelId: 'voice',
      modelString: 'stub:voice',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      reasoningTokens: 0,
    };
    await billRecordedUsage(usage, new Date());
    await billRecordedUsage(usage, new Date());
    await options.onProgress({
      step: 'generating_tts',
      progress: 96,
      scenesGenerated: 1,
      totalScenes: 1,
    });
    return {
      mediaClassroomId,
      stage: { id: lesson.stageId, name: '分数', createdAt: 1, updatedAt: 1 },
      scenes: [
        {
          id: 'scene',
          stageId: lesson.stageId,
          title: '练习',
          type: 'quiz',
          order: 0,
          content: { type: 'quiz', questions: [] },
          actions: [
            {
              id: 'speech',
              type: 'speech',
              text: '认识\u0000分数\ud800。🧮',
              audioId: 'transport',
              audioUrl: `http://localhost/api/classroom-media/${mediaClassroomId}/audio/speech.mp3`,
            },
          ],
        },
      ],
    };
  });
  await startSchoolGeneration(db, actor, lesson.stageId, {
    enableTTS: true,
    requirement: '分数',
    lessonBrief: {
      grade: '三年级',
      textbook: '数学',
      periods: '1课时',
      objectives: '能说出分数表示平均分后的几份',
      baseline: '会平均分',
    },
  });
  await generateSchoolLesson(lesson.stageId, school.id, 'http://localhost');
  await generateSchoolLesson(lesson.stageId, school.id, 'http://localhost');
  expect(mocks.generate).toHaveBeenCalledTimes(1);
  expect(await readSchoolGeneration(db, actor, lesson.stageId)).toMatchObject({
    status: 'succeeded',
    credits: { state: 'settled', actual: 3, delivered: { pages: 1, chars: expect.any(Number) } },
    progress: 100,
  });
  const rows = await db.query<{ kind: string; retail: string; cost: string }>(
    'SELECT kind,retail_milli_yuan AS retail,cost_milli_yuan AS cost FROM saas_ledger WHERE stage_id=$1 ORDER BY kind',
    [lesson.stageId],
  );
  expect(rows.rows.map((row) => [row.kind, Number(row.cost), Number(row.retail)])).toEqual([
    ['lesson_generation', 0, 300],
    ['tts', 2400, 0],
  ]);
  const wallet = await db.query<{ amount: string }>(
    'SELECT balance_milli_yuan AS amount FROM saas_wallets WHERE org_id=$1',
    [school.id],
  );
  expect(Number(wallet.rows[0].amount)).toBe(49700);
  expect(await readStageMeta(database, lesson.stageId)).toMatchObject({
    ownerId: school.id,
    isPublic: false,
    generationComplete: true,
  });
  const saved = await store.loadDocument(lesson.stageId);
  const speech = saved!.scenes[0].actions![0];
  expect(speech).not.toHaveProperty('audioUrl');
  expect(speech.type).toBe('speech');
  if (speech.type !== 'speech') throw new Error('Missing narration');
  expect(speech.text).toBe('认识�分数�。🧮');
  const audio = await assets.resolve({ key: school.id }, speech.audioId!);
  expect(new TextDecoder().decode(audio?.bytes)).toBe('audio');
  expect(await assets.resolve({ key: 'another-school' }, speech.audioId!)).toBeNull();
});

it('resumes a crashed write-back from its checkpoint instead of paying for generation twice', async () => {
  const schools = schoolRepository(db);
  const user = await registerEmailAccount({
    schools,
    email: 'runner2@school.test',
    password: 'classroom-pass',
    name: '老师二',
    kind: 'teacher',
  });
  const school = await createSchool({
    schools,
    userId: user.id,
    orgName: '断点学校',
    now: Date.now(),
    signupCredit: 50_000,
  });
  const actor = { orgId: school.id, userId: user.id };
  const group = await createClassGroup({
    schools,
    actorUserId: user.id,
    orgId: school.id,
    name: '二班',
    adminUserId: user.id,
  });
  const lesson = await prepareLesson(db, { ...actor, classGroupId: group.id, title: '断点课' });
  const store = makeStore(school.id);
  const assets = new PgAssetStore(database, {
    byteStore: new PgAssetByteStore(database),
    withTransaction: (fn) => database.transaction(fn),
  });
  const put = vi.fn(
    (
      scope: Parameters<typeof assets.put>[0],
      blob: Blob,
      options?: Parameters<typeof assets.put>[2],
    ) => assets.put(scope, blob, options),
  );
  mocks.provider = {
    pool: database,
    assetStore: {
      put,
      resolve: (...args: Parameters<typeof assets.resolve>) => assets.resolve(...args),
    },
  };
  let writes = 0;
  mocks.getStore.mockImplementation(async (ownerId, fence) => ({
    saveDocument: async (document: Parameters<typeof store.saveDocument>[0]) => {
      writes += 1;
      if (writes === 1) throw new Error('write-back failed');
      return makeStore(ownerId, fence).saveDocument(document);
    },
  }));
  await mkdir(path.join(mocks.dir, lesson.stageId, 'audio'), { recursive: true });
  await writeFile(path.join(mocks.dir, lesson.stageId, 'audio', 'speech.mp3'), 'audio');
  mocks.generate.mockReset();
  mocks.generate.mockResolvedValue({
    stage: { id: lesson.stageId, name: '断点课', createdAt: 1, updatedAt: 1 },
    scenes: [
      {
        id: 'scene',
        stageId: lesson.stageId,
        title: '练习',
        type: 'quiz',
        order: 0,
        content: { type: 'quiz', questions: [] },
        actions: [
          {
            id: 'speech',
            type: 'speech',
            text: '认识分数',
            audioId: 'transport',
            audioUrl: `http://localhost/api/classroom-media/${lesson.stageId}/audio/speech.mp3`,
          },
        ],
      },
    ],
  });
  await startSchoolGeneration(db, actor, lesson.stageId, {
    requirement: '断点',
    enableTTS: false,
    lessonBrief: {
      grade: '三年级',
      textbook: '数学',
      periods: '1课时',
      objectives: '能说出分数表示平均分后的几份',
      baseline: '会平均分',
    },
  });
  let checkpointConnectionDrops = 0;
  const checkpointDb: SaasDb = {
    ...db,
    query: async (sql, params) => {
      if (
        sql.includes('SET checkpoint = $3::jsonb') &&
        sql.includes("AND status = 'running'") &&
        checkpointConnectionDrops === 0
      ) {
        checkpointConnectionDrops += 1;
        throw new Error('Connection terminated unexpectedly');
      }
      return db.query(sql, params);
    },
  };
  mocks.db = checkpointDb;
  try {
    await generateSchoolLesson(lesson.stageId, school.id, 'http://localhost');
  } finally {
    mocks.db = db;
  }
  expect(await readSchoolGeneration(db, actor, lesson.stageId)).toMatchObject({
    status: 'queued',
    attempts: 1,
    step: 'retrying',
  });
  await generateSchoolLesson(lesson.stageId, school.id, 'http://localhost');
  expect(mocks.generate).toHaveBeenCalledTimes(1);
  expect(put).toHaveBeenCalledTimes(1);
  expect(await readSchoolGeneration(db, actor, lesson.stageId)).toMatchObject({
    status: 'succeeded',
    attempts: 2,
    step: 'completed',
  });
  const saved = await store.loadDocument(lesson.stageId);
  expect(saved?.scenes).toHaveLength(1);
  expect(saved?.stage).toHaveProperty('autoSynthesizeNarration', false);
});
