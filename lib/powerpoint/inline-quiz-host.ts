import pptxgen from 'pptxgenjs';
import type { InlineQuestion } from '@/lib/saas/inline-quiz-model';

type Loadable = { load(properties: string): unknown };
type Range = Loadable & { text: string };
type Frame = Loadable & { isNullObject?: boolean; hasText: boolean; textRange: Range };
type Shape = Loadable & {
  type: string;
  getTextFrameOrNullObject(): Frame;
  group: { shapes: Collection<Shape> };
};
type Collection<T> = Loadable & { items: T[] };
type Tag = Loadable & { isNullObject?: boolean; value: string };
type Slide = {
  id: string;
  shapes: Collection<Shape>;
  tags?: { add(key: string, value: string): void; getItemOrNullObject(key: string): Tag };
};

export type PowerPointContext = {
  sync(): Promise<void>;
  presentation: {
    slides: Collection<Slide>;
    getSelectedSlides?(): Collection<Slide>;
    insertSlidesFromBase64(file: string, options: { targetSlideId: string }): void;
  };
};

export type PowerPointHost = {
  run<T>(callback: (context: PowerPointContext) => Promise<T>): Promise<T>;
};

export async function readPowerPointPages(host: PowerPointHost) {
  return host.run(async (context) => {
    const { slides } = context.presentation;
    slides.load('items/id');
    await context.sync();
    for (const slide of slides.items) slide.shapes.load('items/type');
    await context.sync();

    const slideShapes = slides.items.map((slide) => ({
      id: slide.id,
      shapes: [...slide.shapes.items],
    }));
    let groups = slideShapes.flatMap((slide) =>
      slide.shapes.filter((shape) => shape.type === 'Group').map((shape) => ({ slide, shape })),
    );
    while (groups.length) {
      for (const { shape } of groups) shape.group.shapes.load('items/type');
      await context.sync();
      groups = groups.flatMap(({ slide, shape }) => {
        const children = shape.group.shapes.items;
        slide.shapes.push(...children);
        return children
          .filter((child) => child.type === 'Group')
          .map((child) => ({ slide, shape: child }));
      });
    }

    const frames = slideShapes.map(({ id, shapes }) => ({
      id,
      frames: shapes
        .filter((shape) => shape.type !== 'Group')
        .map((shape) => shape.getTextFrameOrNullObject()),
    }));
    for (const slide of frames) for (const frame of slide.frames) frame.load('hasText');
    await context.sync();
    for (const slide of frames) {
      slide.frames = slide.frames.filter((frame) => !frame.isNullObject && frame.hasText);
      for (const frame of slide.frames) frame.textRange.load('text');
    }
    await context.sync();
    return frames.map(({ id, frames: textFrames }) => ({
      id,
      text: textFrames
        .map((frame) => frame.textRange.text.trim())
        .filter(Boolean)
        .join('\n'),
    }));
  });
}

export async function buildPublicQuizSlide(question: Pick<InlineQuestion, 'prompt' | 'options'>) {
  const deck = new pptxgen();
  deck.layout = 'LAYOUT_WIDE';
  const slide = deck.addSlide();
  slide.addText(question.prompt, {
    x: 0.85,
    y: 0.65,
    w: 11.6,
    h: 1.5,
    color: '12254A',
    fontSize: 28,
    bold: true,
    fit: 'shrink',
    valign: 'middle',
  });
  slide.addText(
    question.options
      .map(({ label }, index) => `${String.fromCharCode(65 + index)}. ${label}`)
      .join('\n'),
    {
      x: 1,
      y: 2.35,
      w: 11.3,
      h: 4.4,
      color: '263B5D',
      fontSize: 24,
      fit: 'shrink',
      valign: 'top',
      breakLine: false,
    },
  );
  const file = await deck.write({ outputType: 'base64' });
  if (typeof file !== 'string') throw new Error('无法生成独立题页');
  return file;
}

export async function insertPowerPointQuizSlide(
  host: PowerPointHost,
  source: { id: string; text: string },
  question: Pick<InlineQuestion, 'prompt' | 'options'>,
) {
  const pages = await readPowerPointPages(host);
  const target = pages.find(({ id }) => id === source.id);
  if (!target || target.text !== source.text) throw new Error('来源页已改变，请重新读取并复核推荐');
  const file = await buildPublicQuizSlide(question);
  return host.run(async (context) => {
    context.presentation.insertSlidesFromBase64(file, { targetSlideId: source.id });
    await context.sync();
  });
}

const BINDING_TAG = 'OPENMAIC_INLINE_QUIZ_V1';

export type PowerPointQuizBinding = {
  stageId: string;
  sceneId: string;
};

export type PowerPointBindingRead =
  | { kind: 'linked'; binding: PowerPointQuizBinding }
  | { kind: 'none' | 'copied' };

async function selectedQuizSlide(context: PowerPointContext) {
  const selected = context.presentation.getSelectedSlides?.();
  if (!selected) throw new Error('当前 PowerPoint 不支持读取所选页');
  selected.load('items/id');
  await context.sync();
  if (selected.items.length !== 1) throw new Error('请选中一张 PPT 题页');
  const slide = selected.items[0];
  if (!slide.tags) throw new Error('当前 PowerPoint 不支持保存题页关联');
  return { id: slide.id, tags: slide.tags };
}

function validBinding(value: unknown): value is PowerPointQuizBinding & { hostSlideId: string } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return [record.stageId, record.sceneId, record.hostSlideId].every(
    (part) => typeof part === 'string' && part.length > 0 && part.length <= 128,
  );
}

export async function linkSelectedPowerPointQuizSlide(
  host: PowerPointHost,
  binding: PowerPointQuizBinding,
) {
  return host.run(async (context) => {
    const slide = await selectedQuizSlide(context);
    const value = { stageId: binding.stageId, sceneId: binding.sceneId, hostSlideId: slide.id };
    if (!validBinding(value)) throw new Error('题页关联标识无效');
    // The file stores only references. The classroom still authorizes each request.
    slide.tags.add(BINDING_TAG, JSON.stringify(value));
    await context.sync();
  });
}

export async function readSelectedPowerPointQuizBinding(
  host: PowerPointHost,
): Promise<PowerPointBindingRead> {
  return host.run(async (context) => {
    const slide = await selectedQuizSlide(context);
    const tag = slide.tags.getItemOrNullObject(BINDING_TAG);
    tag.load('value');
    await context.sync();
    if (tag.isNullObject) return { kind: 'none' };
    let value: unknown;
    try {
      value = JSON.parse(tag.value);
    } catch {
      return { kind: 'none' };
    }
    if (!validBinding(value)) return { kind: 'none' };
    if (value.hostSlideId !== slide.id) return { kind: 'copied' };
    return { kind: 'linked', binding: { stageId: value.stageId, sceneId: value.sceneId } };
  });
}
