import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ClassroomAlreadyExistsError } from '@/lib/server/classroom-storage';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  generateSceneOutlinesFromRequirements: vi.fn(),
  applyOutlineFallbacks: vi.fn(),
  generateSceneContent: vi.fn(),
  generateSceneActions: vi.fn(),
  createSceneWithActions: vi.fn(),
  reserveClassroom: vi.fn(),
  releaseClassroomReservation: vi.fn(),
  persistClassroom: vi.fn(),
  generateClassroomId: vi.fn(),
  generateMediaForClassroom: vi.fn(),
  replaceMediaPlaceholders: vi.fn(),
  generateTTSForClassroom: vi.fn(),
  callLLM: vi.fn(),
}));
const PBLGenerationErrorMock = vi.hoisted(
  () =>
    class PBLGenerationError extends Error {
      readonly statusCode?: number;

      constructor(message: string, options?: { statusCode?: number }) {
        super(message);
        this.name = 'PBLGenerationError';
        this.statusCode = options?.statusCode;
      }
    },
);

vi.mock('@/lib/server/resolve-model', () => ({
  resolveModel: mocks.resolveModel,
}));

vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  // The module graph now reaches the settings store (stage store -> settings),
  // whose init reads PROVIDERS - keep the real exports and stub only the probe.
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));

vi.mock('@/lib/ai/llm', () => ({
  callLLM: mocks.callLLM,
}));

vi.mock('@openmaic/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openmaic/generation')>()),
  generateSceneOutlinesFromRequirements: mocks.generateSceneOutlinesFromRequirements,
  applyOutlineFallbacks: mocks.applyOutlineFallbacks,
  generateSceneContent: mocks.generateSceneContent,
  generateSceneActions: mocks.generateSceneActions,
  PBLGenerationError: PBLGenerationErrorMock,
}));

vi.mock('@/lib/server/scene-generation', () => ({
  createSceneWithActions: mocks.createSceneWithActions,
}));

vi.mock('@/lib/server/classroom-storage', async (importOriginal) => ({
  // Keep the real module (including the real ClassroomAlreadyExistsError) and
  // stub only the calls that touch the filesystem, so the generation path's
  // collision handling is exercised against the actual error class.
  ...(await importOriginal<typeof import('@/lib/server/classroom-storage')>()),
  reserveClassroom: mocks.reserveClassroom,
  releaseClassroomReservation: mocks.releaseClassroomReservation,
  persistClassroom: mocks.persistClassroom,
  generateClassroomId: mocks.generateClassroomId,
}));

vi.mock('@/lib/server/classroom-media-generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/classroom-media-generation')>()),
  generateMediaForClassroom: mocks.generateMediaForClassroom,
  replaceMediaPlaceholders: mocks.replaceMediaPlaceholders,
  generateTTSForClassroom: mocks.generateTTSForClassroom,
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const outline = {
  id: 'outline-1',
  type: 'slide',
  title: 'Retry Basics',
  description: 'Explain retries',
  keyPoints: ['Retry transient failures'],
  order: 1,
} as const;

const slideContent = {
  elements: [],
  remark: 'Retry transient failures',
};

async function generateWithProgress(input: Partial<GenerateClassroomInput> = {}) {
  const progress: Array<{ step: string; progress: number; message: string }> = [];
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  const result = await generateClassroom(
    { requirement: 'Teach retry basics', ...input },
    {
      baseUrl: 'http://localhost',
      onProgress: (event) => {
        progress.push(event);
      },
    },
  );
  return { result, progress };
}

describe('classroom scene generation retries', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) {
      mock.mockReset();
    }
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'language-model' },
      modelInfo: {},
      modelString: 'test:model',
      providerId: 'test',
      apiKey: '',
    });
    mocks.isProviderKeyRequired.mockReturnValue(false);
    mocks.callLLM.mockResolvedValue({ text: 'ok' });
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: {
        languageDirective: 'Use English.',
        outlines: [outline],
      },
    });
    mocks.applyOutlineFallbacks.mockImplementation((value) => value);
    mocks.generateSceneActions.mockResolvedValue([]);
    mocks.createSceneWithActions.mockImplementation((sceneOutline, content, actions, api) => {
      const sceneResult = api.scene.create({
        type: sceneOutline.type,
        title: sceneOutline.title,
        order: sceneOutline.order,
        content: {
          type: 'slide',
          canvas: {
            id: 'slide-1',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            elements: content.elements,
          },
        },
        actions,
      });
      return sceneResult.success ? (sceneResult.data ?? null) : null;
    });
    mocks.persistClassroom.mockImplementation(async ({ id, stage, scenes }) => ({
      id,
      url: `http://localhost/classroom/${id}`,
      stage,
      scenes,
      createdAt: '2026-06-22T00:00:00.000Z',
    }));
    mocks.reserveClassroom.mockResolvedValue(undefined);
    mocks.releaseClassroomReservation.mockResolvedValue(undefined);
    mocks.generateMediaForClassroom.mockResolvedValue({});
    mocks.replaceMediaPlaceholders.mockImplementation(() => undefined);
    mocks.generateTTSForClassroom.mockResolvedValue({ written: 0, total: 0 });
    mocks.generateClassroomId.mockReturnValue('stagegen01');
  });

  it('retries an empty scene content result before skipping the scene', async () => {
    mocks.generateSceneContent.mockResolvedValueOnce(null).mockResolvedValueOnce(slideContent);

    const { result, progress } = await generateWithProgress();

    expect(result.scenesCount).toBe(1);
    expect(mocks.generateSceneContent).toHaveBeenCalledTimes(2);
    expect(progress.some((event) => event.message.includes('Retrying scene 1/1 content'))).toBe(
      true,
    );
  });

  it('saves the outline before the first slide and reuses it after a provider switch', async () => {
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const quota = Object.assign(
      new Error(
        'The free trial quota for the service has been exhausted and postpaid billing is not enabled, so the service cannot be accessed.',
      ),
      { statusCode: 429, isRetryable: true },
    );
    mocks.generateSceneContent.mockRejectedValueOnce(quota).mockResolvedValue(slideContent);
    const saveDraft = vi.fn(
      async (_draft: import('@/lib/server/classroom-generation').ClassroomDraft) => {},
    );
    const input = { requirement: 'A school lesson' };
    const options = { baseUrl: 'http://localhost', stageId: 'school-lesson-1', saveDraft };
    await expect(generateClassroom(input, options)).rejects.toBe(quota);
    const draft = saveDraft.mock.calls[0][0];
    expect(draft).toMatchObject({ plan: { outlines: [outline] }, scenes: [], nextIndex: 0 });
    expect(mocks.generateSceneContent).toHaveBeenCalledTimes(1);
    const result = await generateClassroom(input, { ...options, draft });
    expect(result.scenes).toHaveLength(1);
    expect(mocks.generateSceneOutlinesFromRequirements).toHaveBeenCalledTimes(1);
  });

  it('stops on trial exhaustion and resumes the pending actions without regenerating paid outputs', async () => {
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const failure = Object.assign(
      new Error(
        'The free trial quota for the service has been exhausted and postpaid billing is not enabled',
      ),
      { statusCode: 429, isRetryable: true },
    );
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValueOnce({
      success: true,
      data: {
        languageDirective: 'Use English.',
        outlines: [outline, { ...outline, id: 'two', order: 2, title: 'Second' }],
      },
    });
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateSceneActions.mockResolvedValueOnce([]).mockRejectedValueOnce(failure);
    let draft: import('@/lib/server/classroom-generation').ClassroomDraft | undefined;
    const options = {
      stageId: 'school-lesson-1',
      baseUrl: 'http://localhost',
      saveDraft: async (value: import('@/lib/server/classroom-generation').ClassroomDraft) => {
        draft = JSON.parse(JSON.stringify(value));
      },
    };
    const input = { requirement: '课堂' };
    await expect(generateClassroom(input, options)).rejects.toBe(failure);
    expect(draft).toMatchObject({
      nextIndex: 1,
      content: slideContent,
      scenes: [{ stageId: options.stageId }],
    });
    const result = await generateClassroom(input, { ...options, draft });
    expect(result.scenes).toHaveLength(2);
    expect(mocks.generateSceneOutlinesFromRequirements).toHaveBeenCalledTimes(1);
    expect(mocks.generateSceneContent).toHaveBeenCalledTimes(2);
    expect(mocks.generateSceneActions).toHaveBeenCalledTimes(3);
  });

  it('keeps the school-reserved lesson id throughout generation', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const result = await generateClassroom(
      { requirement: '认识数字' },
      { baseUrl: 'http://localhost', stageId: 'school-lesson-1' },
    );
    expect(result.id).toBe('school-lesson-1');
    expect(result.stage.id).toBe('school-lesson-1');
    expect(result.scenes.every((scene) => scene.stageId === 'school-lesson-1')).toBe(true);
  });

  it('isolates school attempts from a classroom reservation left behind by an older process', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'school-generation-reservations-'));
    const stageId = 'school-lesson-1';
    const { writeJsonFileExclusive } = await vi.importActual<
      typeof import('@/lib/server/classroom-storage')
    >('@/lib/server/classroom-storage');
    const reserve = (id: string) =>
      writeJsonFileExclusive(path.join(root, `${id}.json`), { id, reserved: true });
    try {
      await reserve(stageId);
      mocks.reserveClassroom.mockImplementation(reserve);
      mocks.generateClassroomId.mockReturnValueOnce('attempt001').mockReturnValueOnce('attempt002');
      mocks.generateSceneContent.mockResolvedValue(slideContent);
      const { generateClassroom } = await import('@/lib/server/classroom-generation');
      const input = { requirement: '认识数字', enableTTS: true };
      const options = { baseUrl: 'http://localhost', stageId };
      const first = await generateClassroom(input, options);
      // Leave the first attempt's reservation in place, as it would be after a crash.
      const next = await generateClassroom(input, options);
      expect(first).toMatchObject({ id: stageId, mediaClassroomId: 'attempt001' });
      expect(next).toMatchObject({ id: stageId, mediaClassroomId: 'attempt002' });
      expect(next.scenes.map((scene) => scene.stageId)).toEqual([stageId]);
      expect(mocks.generateTTSForClassroom.mock.calls.map((args) => args[1])).toEqual([
        'attempt001',
        'attempt002',
      ]);
      expect(mocks.persistClassroom).not.toHaveBeenCalled();
      expect(JSON.parse(await readFile(path.join(root, `${stageId}.json`), 'utf8'))).toEqual({
        id: stageId,
        reserved: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('forwards classroom thinking config to scene retry LLM calls', async () => {
    const thinkingConfig = { enabled: true, effort: 'high' };
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'language-model' },
      modelInfo: {},
      modelString: 'test:model',
      providerId: 'test',
      apiKey: '',
      thinkingConfig,
    });
    mocks.generateSceneContent.mockImplementation(async (_outline, aiCall) => {
      await aiCall('system', 'user');
      return slideContent;
    });

    await generateWithProgress();

    expect(mocks.callLLM).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0 }),
      'generate-classroom-scene',
      undefined,
      thinkingConfig,
    );
  });

  it('retries retryable action generation errors', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateSceneActions
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { statusCode: 429 }))
      .mockResolvedValueOnce([]);

    const { result, progress } = await generateWithProgress();

    expect(result.scenesCount).toBe(1);
    expect(mocks.generateSceneActions).toHaveBeenCalledTimes(2);
    expect(progress.some((event) => event.message.includes('Retrying scene 1/1 actions'))).toBe(
      true,
    );
  });

  it('does not retry non-retryable action generation errors', async () => {
    const unauthorized = Object.assign(new Error('Unauthorized'), { statusCode: 401 });
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateSceneActions.mockRejectedValue(unauthorized);

    await expect(generateWithProgress()).rejects.toBe(unauthorized);

    expect(mocks.generateSceneActions).toHaveBeenCalledTimes(1);
  });

  it('converts only PBLGenerationError to a null scene result', async () => {
    const { containPBLGenerationError } = await import('@/lib/server/classroom-generation');

    expect(
      containPBLGenerationError(
        new PBLGenerationErrorMock('both planners failed'),
        'Failed PBL scene',
      ),
    ).toBeNull();

    const unrelated = new Error('unrelated failure');
    expect(() => containPBLGenerationError(unrelated, 'Other scene')).toThrow(unrelated);
  });

  it('does not retry a status-less PBL failure and completes surrounding slides', async () => {
    const outlines = [
      { ...outline, id: 'outline-slide-1', title: 'Opening slide', order: 0 },
      {
        ...outline,
        id: 'outline-pbl',
        type: 'pbl' as const,
        title: 'Practice project',
        order: 1,
        pblConfig: {
          projectTopic: 'Retries',
          projectDescription: 'Practice resilient generation',
          targetSkills: ['Retry handling'],
        },
      },
      { ...outline, id: 'outline-slide-2', title: 'Closing slide', order: 2 },
    ];
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'Use English.', outlines },
    });
    mocks.generateSceneContent.mockImplementation(async (sceneOutline) => {
      if (sceneOutline.type === 'pbl') {
        throw new PBLGenerationErrorMock('both planners failed');
      }
      return slideContent;
    });

    const { result } = await generateWithProgress();
    const pblCalls = mocks.generateSceneContent.mock.calls.filter(
      ([sceneOutline]) => sceneOutline.type === 'pbl',
    );

    expect(result.scenesCount).toBe(2);
    expect(result.scenes.map((scene) => scene.title)).toEqual(['Opening slide', 'Closing slide']);
    expect(pblCalls).toHaveLength(1);
  });

  it('does not retry a 401 PBL failure and completes surrounding slides', async () => {
    const outlines = [
      { ...outline, id: 'outline-slide-1', title: 'Opening slide', order: 0 },
      {
        ...outline,
        id: 'outline-pbl',
        type: 'pbl' as const,
        title: 'Practice project',
        order: 1,
        pblConfig: {
          projectTopic: 'Retries',
          projectDescription: 'Practice resilient generation',
          targetSkills: ['Retry handling'],
        },
      },
      { ...outline, id: 'outline-slide-2', title: 'Closing slide', order: 2 },
    ];
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'Use English.', outlines },
    });
    mocks.generateSceneContent.mockImplementation(async (sceneOutline) => {
      if (sceneOutline.type === 'pbl') {
        throw new PBLGenerationErrorMock('provider key rejected', { statusCode: 401 });
      }
      return slideContent;
    });

    const { result } = await generateWithProgress();
    const pblCalls = mocks.generateSceneContent.mock.calls.filter(
      ([sceneOutline]) => sceneOutline.type === 'pbl',
    );

    expect(result.scenesCount).toBe(2);
    expect(result.scenes.map((scene) => scene.title)).toEqual(['Opening slide', 'Closing slide']);
    expect(pblCalls).toHaveLength(1);
  });

  it('retries a 429 PBL failure before skipping it and completing surrounding slides', async () => {
    vi.useFakeTimers();
    try {
      const outlines = [
        { ...outline, id: 'outline-slide-1', title: 'Opening slide', order: 0 },
        {
          ...outline,
          id: 'outline-pbl',
          type: 'pbl' as const,
          title: 'Practice project',
          order: 1,
          pblConfig: {
            projectTopic: 'Retries',
            projectDescription: 'Practice resilient generation',
            targetSkills: ['Retry handling'],
          },
        },
        { ...outline, id: 'outline-slide-2', title: 'Closing slide', order: 2 },
      ];
      mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
        success: true,
        data: { languageDirective: 'Use English.', outlines },
      });
      mocks.generateSceneContent.mockImplementation(async (sceneOutline) => {
        if (sceneOutline.type === 'pbl') {
          throw new PBLGenerationErrorMock('provider rate limited', { statusCode: 429 });
        }
        return slideContent;
      });

      const generation = generateWithProgress();
      await vi.runAllTimersAsync();
      const { result } = await generation;
      const pblCalls = mocks.generateSceneContent.mock.calls.filter(
        ([sceneOutline]) => sceneOutline.type === 'pbl',
      );

      expect(result.scenesCount).toBe(2);
      expect(result.scenes.map((scene) => scene.title)).toEqual(['Opening slide', 'Closing slide']);
      expect(pblCalls).toHaveLength(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reserves the id before generating and overwrites it on persist', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);

    await generateWithProgress();

    expect(mocks.reserveClassroom).toHaveBeenCalledTimes(1);
    const [reservedId, reservedStage] = mocks.reserveClassroom.mock.calls[0];
    expect(reservedId).toBe('stagegen01');
    expect(reservedStage.id).toBe('stagegen01');

    // The id is already owned, so the final persist is a plain overwrite.
    expect(mocks.persistClassroom).toHaveBeenCalledTimes(1);
    const [data, baseUrl, options] = mocks.persistClassroom.mock.calls[0];
    expect(baseUrl).toBe('http://localhost');
    expect(options).toBeUndefined();
    expect(data.id).toBe('stagegen01');
    expect(data.stage.id).toBe('stagegen01');
    for (const scene of data.scenes) {
      expect(scene.stageId).toBe('stagegen01');
    }
  });

  it('releases the reservation when generation fails before the final persist', async () => {
    // Zero outlines reach the "No scenes were generated" failure after the id
    // has already been reserved.
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'Use English.', outlines: [] },
    });

    await expect(generateWithProgress()).rejects.toThrow('No scenes were generated');

    expect(mocks.reserveClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.reserveClassroom).toHaveBeenCalledWith('stagegen01', expect.anything());
    expect(mocks.persistClassroom).not.toHaveBeenCalled();
    expect(mocks.releaseClassroomReservation).toHaveBeenCalledTimes(1);
    expect(mocks.releaseClassroomReservation).toHaveBeenCalledWith('stagegen01');
  });

  it('does not release the reservation after a successful persist', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);

    const { result } = await generateWithProgress();

    expect(result.id).toBe('stagegen01');
    expect(mocks.persistClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.releaseClassroomReservation).not.toHaveBeenCalled();
  });

  it('retries a colliding reservation before media and only generates for the final id', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateClassroomId.mockReturnValueOnce('stagegen01').mockReturnValueOnce('stagegen02');
    mocks.reserveClassroom
      .mockRejectedValueOnce(new ClassroomAlreadyExistsError('stagegen01'))
      .mockResolvedValueOnce(undefined);

    const { result } = await generateWithProgress({
      enableImageGeneration: true,
      enableTTS: true,
    });

    expect(result.id).toBe('stagegen02');
    expect(result.stage.id).toBe('stagegen02');

    // The colliding id is rejected at reservation time and replaced.
    expect(mocks.reserveClassroom).toHaveBeenCalledTimes(2);
    expect(mocks.reserveClassroom.mock.calls[0][0]).toBe('stagegen01');
    expect(mocks.reserveClassroom.mock.calls[1][0]).toBe('stagegen02');

    // Media and TTS run only after the winning reservation, and only for the
    // final id — never for the id that collided.
    expect(mocks.generateMediaForClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.generateMediaForClassroom.mock.calls[0][1]).toBe('stagegen02');
    expect(mocks.generateTTSForClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.generateTTSForClassroom.mock.calls[0][1]).toBe('stagegen02');
    const winningReservationOrder = mocks.reserveClassroom.mock.invocationCallOrder[1];
    expect(winningReservationOrder).toBeLessThan(
      mocks.generateMediaForClassroom.mock.invocationCallOrder[0],
    );
    expect(winningReservationOrder).toBeLessThan(
      mocks.generateTTSForClassroom.mock.invocationCallOrder[0],
    );

    // The final persist overwrites the reserved id; there is no post-media retry.
    expect(mocks.persistClassroom).toHaveBeenCalledTimes(1);
    const [retry] = mocks.persistClassroom.mock.calls[0];
    expect(retry.id).toBe('stagegen02');
    expect(retry.stage.id).toBe('stagegen02');
    for (const scene of retry.scenes) {
      expect(scene.stageId).toBe('stagegen02');
    }
  });
  it('includes media and narration item counts in observable generation progress', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateMediaForClassroom.mockImplementation(async (_outlines, _id, _url, progress) => {
      await progress?.({ completed: 2, total: 3, failed: 1 });
      return {};
    });
    mocks.generateTTSForClassroom.mockImplementation(
      async (
        _scenes: unknown,
        _id: unknown,
        _url: unknown,
        _signal: unknown,
        progress?: (item: { written: number; total: number; failed?: number }) => Promise<void>,
      ) => {
        await progress?.({ written: 4, total: 6, failed: 0 });
        return { written: 4, total: 6 };
      },
    );
    const { progress } = await generateWithProgress({
      enableImageGeneration: true,
      enableTTS: true,
    });
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: 'generating_media',
          itemsCompleted: 2,
          itemsTotal: 3,
          mediaFailed: 1,
        }),
        expect.objectContaining({
          step: 'generating_tts',
          itemsCompleted: 4,
          itemsTotal: 6,
          ttsFailed: 0,
        }),
      ]),
    );
  });

  it.each([0, 1, 3])(
    'reports final coverage even without TTS callbacks (%i written)',
    async (written) => {
      mocks.generateSceneContent.mockResolvedValue(slideContent);
      mocks.generateTTSForClassroom.mockResolvedValue({ written, total: 3 });
      const { progress } = await generateWithProgress({ enableTTS: true });
      expect(progress.find((event) => event.step === 'persisting')).toMatchObject({
        ttsFailed: 3 - written,
        itemsCompleted: written,
        itemsTotal: 3,
      });
    },
  );

  it('surfaces partial TTS coverage on the classroom result', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockResolvedValue({ written: 1, total: 3 });

    const { result } = await generateWithProgress({ enableTTS: true });

    expect(result.ttsCoverage).toEqual({ written: 1, total: 3 });
    expect(result.warning).toBe(
      'TTS generation INCOMPLETE: 1 written, 2 speech actions left silent',
    );
  });

  it('records complete TTS coverage without a warning', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockResolvedValue({ written: 4, total: 4 });

    const { result } = await generateWithProgress({ enableTTS: true });

    expect(result.ttsCoverage).toEqual({ written: 4, total: 4 });
    expect(result.warning).toBeUndefined();
  });

  it('omits TTS coverage when TTS is disabled', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);

    const disabled = await generateWithProgress({ enableTTS: false });
    expect(disabled.result.ttsCoverage).toBeUndefined();
    expect(disabled.result.warning).toBeUndefined();
    expect(mocks.generateTTSForClassroom).not.toHaveBeenCalled();
  });

  it('uses the locked school narrator and disables browser fallback on incomplete synthesis', async () => {
    vi.stubEnv('SCHOOL_TTS_PROVIDER', 'tencent');
    try {
      mocks.generateSceneContent.mockResolvedValue(slideContent);
      mocks.generateSceneActions.mockResolvedValue([{ id: 'say', type: 'speech', text: '讲解稿' }]);
      mocks.generateTTSForClassroom.mockResolvedValue({ written: 0, total: 1, stopped: 'quota' });
      const { generateClassroom } = await import('@/lib/server/classroom-generation');
      const onProgress = vi.fn();
      const result = await generateClassroom(
        { requirement: '学校课堂', enableTTS: true },
        { baseUrl: 'http://localhost', stageId: 'locked-tts', onProgress },
      );
      expect(mocks.generateTTSForClassroom.mock.calls[0]?.[5]).toBe('tencent');
      expect(result.stage.autoSynthesizeNarration).toBe(false);
      expect(result.scenes[0].actions?.[0]).toMatchObject({ type: 'speech', text: '讲解稿' });
      expect(onProgress).toHaveBeenCalledWith(
        expect.objectContaining({ step: 'persisting', ttsFailed: 1, ttsStopped: 'quota' }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('fits narration to the teacher’s minutes before saving the draft and calling TTS', async () => {
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const saveDraft = vi.fn();
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValueOnce({
      success: true,
      data: { languageDirective: 'Use Chinese.', outlines: [{ ...outline, title: '低温钢' }] },
    });
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateSceneActions.mockImplementationOnce(async (_, __, call) => {
      await call('Write the script', 'Lesson');
      return [{ id: 'voice', type: 'speech', text: '钢'.repeat(2555) }];
    });
    const corrected = '讲'.repeat(1454) + '。';
    mocks.callLLM.mockResolvedValueOnce({ text: 'draft' }).mockResolvedValueOnce({
      text: JSON.stringify([corrected]),
    });
    await generateClassroom(
      {
        requirement: '介绍低温钢',
        lessonBrief: {
          grade: '大三',
          textbook: '',
          periods: '5 分钟微课',
          objectives: '选材',
          baseline: '',
        },
        enableTTS: true,
      },
      { stageId: 'timed', baseUrl: 'http://localhost', saveDraft },
    );
    expect(mocks.generateSceneOutlinesFromRequirements.mock.calls[0][0].requirement).toContain(
      '5 minutes of normal-speed narration',
    );
    expect(mocks.callLLM.mock.calls[0][0].messages[0].content).toContain('1455 Chinese characters');
    const speech = { id: 'voice', type: 'speech', text: corrected };
    expect(saveDraft.mock.calls.at(-1)?.[0].scenes[0].actions).toEqual([speech]);
    expect(mocks.generateTTSForClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.generateTTSForClassroom.mock.calls[0][0][0].actions).toEqual([speech]);
  });

  it('renders interactive and quiz outlines as slides for a school lesson without narration', async () => {
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValueOnce({
      success: true,
      data: {
        languageDirective: 'Use English.',
        outlines: [
          { ...outline, type: 'interactive', widgetType: 'procedural-skill', title: 'Experiment' },
          { ...outline, id: 'outline-2', type: 'quiz', order: 2, title: 'Practice question' },
        ],
      },
    });
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateSceneActions.mockResolvedValue([{ id: 'speech', type: 'speech', text: 'Notes' }]);
    const { generateClassroom } = await import('@/lib/server/classroom-generation');

    const result = await generateClassroom(
      { requirement: 'Teach retry basics', enableTTS: false },
      { stageId: 'school-lesson', baseUrl: 'http://localhost' },
    );

    expect(mocks.generateSceneOutlinesFromRequirements.mock.calls[0][0].requirement).toContain(
      'Use only slide scenes',
    );
    expect(result.scenes.map(({ title, type }) => [title, type])).toEqual([
      ['Experiment', 'slide'],
      ['Practice question', 'slide'],
    ]);
    expect(result.scenes[0].actions).toEqual([{ id: 'speech', type: 'speech', text: 'Notes' }]);
    expect(mocks.generateTTSForClassroom).not.toHaveBeenCalled();
  });

  it('reports skipped TTS coverage and a warning when enabled TTS writes nothing', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockResolvedValue({ written: 0, total: 2 });

    const skipped = await generateWithProgress({ enableTTS: true });

    expect(skipped.result.ttsCoverage).toEqual({ written: 0, total: 2 });
    expect(skipped.result.warning).toBe(
      'TTS generation INCOMPLETE: 0 written, 2 speech actions left silent',
    );
    expect(skipped.progress.some((event) => event.message === skipped.result.warning)).toBe(true);
  });

  it('does not warn when requested TTS has no narratable speech', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockResolvedValue({ written: 0, total: 0 });

    const empty = await generateWithProgress({ enableTTS: true });

    expect(empty.result.ttsCoverage).toEqual({ written: 0, total: 0 });
    expect(empty.result.warning).toBeUndefined();
  });

  it('forwards TTS clip heartbeats as generating_tts progress', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockImplementation(
      async (
        _scenes: unknown,
        _classroomId: unknown,
        _baseUrl: unknown,
        _signal: unknown,
        onProgress?: (progress: { written: number; total: number }) => Promise<void> | void,
      ) => {
        await onProgress?.({ written: 1, total: 4 });
        await onProgress?.({ written: 4, total: 4 });
        return { written: 4, total: 4 };
      },
    );

    const { result, progress } = await generateWithProgress({ enableTTS: true });

    expect(mocks.generateTTSForClassroom.mock.calls[0]?.[4]).toEqual(expect.any(Function));
    expect(result.ttsCoverage).toEqual({ written: 4, total: 4 });
    expect(result.warning).toBeUndefined();
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: 'generating_tts',
          progress: 94,
          message: 'Generating TTS audio (1/4)',
        }),
        expect.objectContaining({
          step: 'generating_tts',
          progress: 97,
          message: 'Generating TTS audio (4/4)',
        }),
      ]),
    );
  });

  it('reports zero TTS coverage and a warning when the TTS phase throws', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockRejectedValue(new Error('tts down'));

    const failed = await generateWithProgress({ enableTTS: true });

    expect(failed.result.ttsCoverage).toEqual({ written: 0, total: 0 });
    expect(failed.result.warning).toBe('TTS generation phase failed');
    expect(failed.result.id).toBe('stagegen01');
    expect(mocks.persistClassroom).toHaveBeenCalledTimes(1);
  });

  it('propagates TTS cancellation instead of recording a successful warning', async () => {
    mocks.generateSceneContent.mockResolvedValue(slideContent);
    mocks.generateTTSForClassroom.mockRejectedValue(new DOMException('Aborted', 'AbortError'));

    await expect(generateWithProgress({ enableTTS: true })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mocks.persistClassroom).not.toHaveBeenCalled();
  });
});
