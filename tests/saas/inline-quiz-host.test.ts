import { expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import {
  buildPublicQuizSlide,
  insertPowerPointQuizSlide,
  readSelectedPowerPointQuizBinding,
  linkSelectedPowerPointQuizSlide,
  readPowerPointPages,
  type PowerPointHost,
} from '@/lib/powerpoint/inline-quiz-host';

const question = {
  prompt: '什么用于最终评估？',
  options: [
    { id: 'a', label: '验证集' },
    { id: 'b', label: '测试集' },
  ],
  correctOptionId: 'b',
  explanation: '仅教师可见的解析',
};

function hostStub() {
  const load = vi.fn();
  const insert = vi.fn();
  const textFrame = { load, hasText: true, textRange: { load, text: '评估依据' } };
  const geometry = {
    load,
    type: 'TextBox',
    getTextFrameOrNullObject: () => textFrame,
    group: { shapes: { load, items: [] } },
  };
  const shape = { ...geometry, type: 'Group', group: { shapes: { load, items: [geometry] } } };
  const context = {
    sync: vi.fn().mockResolvedValue(undefined),
    presentation: {
      slides: {
        load,
        items: [
          { id: '4', shapes: { load, items: [shape] } },
          { id: '2', shapes: { load, items: [] } },
        ],
      },
      insertSlidesFromBase64: insert,
    },
  };
  const host: PowerPointHost = { run: (callback) => callback(context) };
  return { host, insert };
}

it('reads ordered page IDs and nested text, and inserts only after a matching source page', async () => {
  const { host, insert } = hostStub();
  expect(await readPowerPointPages(host)).toEqual([
    { id: '4', text: '评估依据' },
    { id: '2', text: '' },
  ]);
  await expect(
    insertPowerPointQuizSlide(host, { id: '4', text: '旧内容' }, question),
  ).rejects.toThrow('来源页已改变');
  expect(insert).not.toHaveBeenCalled();
  await insertPowerPointQuizSlide(host, { id: '4', text: '评估依据' }, question);
  expect(insert).toHaveBeenCalledWith(expect.any(String), { targetSlideId: '4' });
});

it('generates a real one-page PPTX with public choices and no answer or explanation', async () => {
  const base64 = await buildPublicQuizSlide(question);
  const zip = await JSZip.loadAsync(base64, { base64: true });
  const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  expect(slides).toHaveLength(1);
  const xml = await zip.file(slides[0])?.async('string');
  expect(xml).toContain(question.prompt);
  expect(xml).toContain('B. 测试集');
  expect(xml).not.toContain(question.explanation);
  expect(xml).not.toContain('正确答案');
});

it('restores a saved slide binding, keeps it after moving, and detects copies', async () => {
  const load = vi.fn();
  const tags = new Map<string, string>();
  const slide = {
    id: 'original',
    shapes: { load, items: [] },
    tags: {
      add(key: string, value: string) {
        tags.set(key, value);
      },
      getItemOrNullObject(key: string) {
        return { load, value: tags.get(key) ?? '', isNullObject: !tags.has(key) };
      },
    },
  };
  const makeHost = (id: string): PowerPointHost => ({
    run: (callback) =>
      callback({
        sync: async () => {},
        presentation: {
          slides: { load, items: [] },
          insertSlidesFromBase64: vi.fn(),
          getSelectedSlides: () => ({ load, items: [{ ...slide, id }] }),
        },
      }),
  });
  const binding = { stageId: 'course-lesson', sceneId: 'online-question' };
  expect(await readSelectedPowerPointQuizBinding(makeHost('original'))).toEqual({ kind: 'none' });
  await linkSelectedPowerPointQuizSlide(makeHost('original'), binding);
  expect(await readSelectedPowerPointQuizBinding(makeHost('original'))).toEqual({
    kind: 'linked',
    binding,
  });
  expect(await readSelectedPowerPointQuizBinding(makeHost('copied'))).toEqual({ kind: 'copied' });
  expect(JSON.parse([...tags.values()][0])).toEqual({ ...binding, hostSlideId: 'original' });
});
