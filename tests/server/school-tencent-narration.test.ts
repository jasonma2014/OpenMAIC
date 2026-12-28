import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { generateTTSForClassroom } from '@/lib/server/classroom-media-generation';
import { createTencentNarrator, NarrationUnavailable } from '@/lib/server/tencent-narration';
import { TTSRateLimitError, generateTTS } from '@/lib/audio/tts-providers';
import { schoolNarrationMode } from '@/lib/saas/narration';
import { quoteLessonCost } from '@/lib/saas/quote';
import type { Scene } from '@/lib/types/stage';

const mock = vi.hoisted(() => ({ speak: vi.fn(), client: vi.fn() }));
vi.mock('tencentcloud-sdk-nodejs-tts', () => ({
  tts: {
    v20190823: {
      Client: class {
        constructor(options: unknown) {
          mock.client(options);
        }
        TextToVoice = mock.speak;
      },
    },
  },
}));
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>();
  return { ...fs, promises: { ...fs.promises, mkdir: vi.fn(), writeFile: vi.fn() } };
});
vi.mock('@/lib/audio/tts-providers', async (original) => ({
  ...(await original<typeof import('@/lib/audio/tts-providers')>()),
  generateTTS: vi.fn(),
}));
const mp3 = Buffer.from('ID3-test-clip');
const response = { Audio: mp3.toString('base64') };
function lesson(...texts: string[]): Scene[] {
  return [
    {
      id: 'first',
      stageId: 'example',
      order: 1,
      title: '讲解',
      type: 'slide',
      content: { type: 'slide', canvas: { elements: [] } },
      actions: texts.map((text, i) => ({ type: 'speech', id: 'line_' + i, text })),
    },
  ] as unknown as Scene[];
}
function run(data: Scene[], notify = vi.fn()) {
  return generateTTSForClassroom(
    data,
    'test-lesson',
    'http://localhost',
    undefined,
    notify,
    schoolNarrationMode(),
  );
}
describe('Tencent-only school narration', () => {
  beforeEach(() => {
    vi.stubEnv('SCHOOL_TTS_PROVIDER', 'tencent');
    vi.stubEnv('TTS_TENCENT_SECRET_ID', 'example-id');
    vi.stubEnv('TTS_TENCENT_SECRET_KEY', 'example-secret');
    vi.stubEnv('TTS_MINIMAX_API_KEY', 'configured-elsewhere');
    vi.stubEnv('TTS_MIN_INTERVAL_MS', '0');
    mock.speak.mockReset().mockResolvedValue(response);
  });
  afterEach(() => {
    expect(generateTTS).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });
  it('uses the premium pool with the fixed voice and stores a playable asset per sentence group', async () => {
    const input = '甲'.repeat(95) + '。' + '乙'.repeat(99) + '。';
    const data = lesson(input, '丙'.repeat(149) + '🧮结束。');
    const notify = vi.fn();
    expect(await run(data, notify)).toEqual({ written: 4, total: 4 });
    expect(mock.client).toHaveBeenCalledTimes(1);
    const requests = mock.speak.mock.calls.map(([req]) => req);
    expect(requests.map((r) => r.Text).join('')).toEqual(input + '丙'.repeat(149) + '🧮结束。');
    expect(
      requests.every(
        (r) =>
          r.Text.length <= 150 &&
          !r.Text.includes('�') &&
          Buffer.from(r.Text).toString() === r.Text,
      ),
    ).toBe(true);
    expect(new Set(requests.map((r) => r.SessionId)).size).toBe(4);
    for (const req of requests)
      expect(req).toMatchObject({ VoiceType: 101001, SampleRate: 16000, Codec: 'mp3' });
    expect(fs.writeFile).toHaveBeenCalledTimes(4);
    expect(fs.writeFile).toHaveBeenCalledWith(expect.stringMatching(/\.mp3$/), mp3);
    expect(notify).toHaveBeenLastCalledWith({ written: 4, total: 4, failed: 0 });
    const lines = data[0].actions as unknown as { audioUrl: string; audioId: string }[];
    expect(new Set(lines.map((l) => l.audioId)).size).toBe(4);
    expect(lines.every((l) => l.audioUrl.endsWith('/' + l.audioId + '.mp3'))).toBe(true);
  });
  it.each([
    'UnsupportedOperation.NoFreeAccount',
    'UnsupportedOperation.PkgExhausted',
    'UnsupportedOperation.AccountArrears',
  ])('preserves existing clips and stops the remainder at %s', async (code) => {
    mock.speak.mockResolvedValueOnce(response).mockRejectedValueOnce({ code });
    const data = lesson('第一段。', '第二段。', '第三段。');
    const notify = vi.fn();
    expect(await run(data, notify)).toEqual({ written: 1, total: 3, stopped: 'quota' });
    expect(mock.speak).toHaveBeenCalledTimes(2);
    expect(fs.writeFile).toHaveBeenCalledOnce();
    expect(data[0].actions?.[0]).toHaveProperty('audioId');
    expect(data[0].actions?.[2]).not.toHaveProperty('audioId');
    expect(notify).toHaveBeenLastCalledWith({ written: 1, total: 3, failed: 2 });
  });
  it.each([
    { code: 'AuthFailure.SignatureFailure' },
    { code: 'UnauthorizedOperation' },
    { code: 'ResourceUnavailable' },
  ])('redacts SDK data and fails closed for %o', async (e) => {
    mock.speak.mockRejectedValue({ ...e, message: 'do-not-log-this' });
    await expect(createTencentNarrator()('test')).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Tencent TTS: unavailable',
    });
    expect(await run(lesson('正文', '继续'))).toMatchObject({
      written: 0,
      total: 2,
      stopped: 'unavailable',
    });
    expect(mock.speak).toHaveBeenCalledTimes(2);
  });
  it('distinguishes an ordinary throttle from quota exhaustion', async () => {
    mock.speak.mockRejectedValueOnce({ code: 'LimitExceeded.AccessLimit' });
    await expect(createTencentNarrator()('试听')).rejects.toBeInstanceOf(TTSRateLimitError);
  });
  it('skips network access when CAM credentials are missing, mode is misspelled or a request is cancelled', async () => {
    const controller = new AbortController();
    const act = createTencentNarrator();
    controller.abort();
    await expect(act('未开始', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    vi.stubEnv('TTS_TENCENT_SECRET_KEY', '');
    expect(createTencentNarrator).toThrow(NarrationUnavailable);
    vi.stubEnv('SCHOOL_TTS_PROVIDER', 'tenecnt');
    expect(schoolNarrationMode()).toBe('off');
    await expect(run(lesson('不能切换付费语音'))).rejects.toMatchObject({ reason: 'unavailable' });
    expect(mock.speak).not.toHaveBeenCalled();
  });
  it.each([{ Audio: '' }, { Audio: 'not-a-clip' }, { ...response, SessionId: 'unexpected' }])(
    'rejects corrupt, empty and mismatched payloads',
    async (result) => {
      mock.speak.mockResolvedValue(result);
      expect(await run(lesson('安全测试'))).toMatchObject({
        written: 0,
        total: 1,
        stopped: 'unavailable',
      });
      expect(fs.writeFile).not.toHaveBeenCalled();
    },
  );
  it('removes the MiniMax cost from the quote only when the school cannot use MiniMax', () => {
    const at = new Date('2026-09-23T12:30:00.000Z');
    const tencent = quoteLessonCost(at);
    vi.stubEnv('SCHOOL_TTS_PROVIDER', 'configured');
    expect(quoteLessonCost(at)).toBeGreaterThan(tencent);
    vi.stubEnv('SCHOOL_TTS_PROVIDER', 'off');
    expect(quoteLessonCost(at)).toBe(tencent);
  });
});
