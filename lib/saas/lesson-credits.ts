import { lessonMinutes } from './lesson-duration';
import { minimaxBillingChars } from './pricing';

export const milliYuanPerPoint = 100;

export function formatPoints(milliYuan: number) {
  return (milliYuan / milliYuanPerPoint).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export type LessonOptions = {
  requirement: string;
  lessonBrief?: { periods?: string };
  enableImageGeneration?: boolean;
  enableVideoGeneration?: boolean;
  enableTTS?: boolean;
};

export type Delivery = { pages: number; images: number; chars: number; videos: number };

// Store the quoted unit prices with the job so later changes cannot reprice an old lesson.
export const lessonRates = { page: 2, image: 1, perThousandChars: 5, video: 50 };
export function quoteItems({ pages, images, chars, videos }: Delivery, rates: typeof lessonRates) {
  return [
    { name: '课件', quantity: pages, unit: '页', rate: rates.page, points: pages * rates.page },
    {
      name: '新配图',
      quantity: images,
      unit: '张',
      rate: rates.image,
      points: images * rates.image,
    },
    {
      name: '旁白',
      quantity: chars,
      unit: '计费字符',
      rate: rates.perThousandChars / 1000,
      points: (chars * rates.perThousandChars) / 1000,
    },
    { name: '视频', quantity: videos, unit: '个', rate: rates.video, points: videos * rates.video },
  ];
}

function priceV1(delivery: Delivery, rates: typeof lessonRates) {
  // Sum integer thousandths to round the entire lesson just once.
  return (
    quoteItems(delivery, rates).reduce((sum, item) => sum + Math.round(item.points * 1000), 0) /
    1000
  );
}

export function lessonQuote(options: LessonOptions) {
  const requested = options.requirement
    .normalize('NFKC')
    .match(/(?:^|[^0-9.第])([1-9]\d{0,3})\s*(?:页|张幻灯片)/);
  const duration = options.enableTTS
    ? lessonMinutes(options.lessonBrief?.periods ?? '')
    : undefined;
  const minutes = duration && Math.min(duration, 1440);
  const pages = Number(requested?.[1]) || (minutes ? Math.ceil(minutes) : 8);
  const planned = {
    pages,
    images: options.enableImageGeneration ? pages : 0,
    chars: options.enableTTS ? (minutes ? Math.ceil(minutes * 600) : pages * 1500) : 0,
    videos: options.enableVideoGeneration ? 1 : 0,
  };
  const estimated = Math.ceil(priceV1(planned, lessonRates));
  return { version: 1 as const, rates: lessonRates, planned, estimated, max: estimated * 2 };
}

export type CreditBill = ReturnType<typeof lessonQuote> &
  (
    | { state: 'held' }
    | { state: 'released'; actual: 0 }
    | { state: 'settled'; delivered: Delivery; rounding: number; subtotal: number; actual: number }
  );

export function settleCredits(
  bill: CreditBill,
  delivered?: Delivery,
): Exclude<CreditBill, { state: 'held' }> {
  if (bill.state !== 'held') throw new Error('Lesson credits already settled');
  if (!delivered) return { ...bill, state: 'released', actual: 0 };
  const raw = priceV1(delivered, bill.rates);
  const subtotal = Math.ceil(raw);
  return {
    ...bill,
    state: 'settled',
    delivered,
    subtotal,
    rounding: Math.round((subtotal - raw) * 1000) / 1000,
    actual: Math.min(subtotal, bill.max),
  };
}

type MediaScenes = readonly {
  actions?: readonly { type: string; text?: unknown; audioUrl?: unknown }[];
}[];

/** Count only media referenced by the delivered scenes and imported into school storage. */
export function measureDelivery(
  input: Omit<LessonOptions, 'requirement' | 'lessonBrief'>,
  scenes: MediaScenes,
  assets: Record<string, string>,
): Delivery {
  const audio = new Set<string>();
  const images = new Set<string>();
  const videos = new Set<string>();
  let chars = 0;
  for (const scene of scenes) {
    for (const action of scene.actions ?? []) {
      if (
        !input.enableTTS ||
        action.type !== 'speech' ||
        typeof action.audioUrl !== 'string' ||
        typeof action.text !== 'string'
      )
        continue;
      const id = assets[action.audioUrl];
      if (!id || audio.has(id)) continue;
      audio.add(id);
      chars += minimaxBillingChars(action.text);
    }
  }
  for (const [url, id] of Object.entries(assets)) {
    const path = url.split(/[?#]/, 1)[0];
    if (!/\/media\/[^/]+$/i.test(path)) continue;
    if (/\.(mp4|webm)$/i.test(path)) {
      if (input.enableVideoGeneration) videos.add(id);
    } else if (input.enableImageGeneration && /\.(png|jpe?g|webp|gif|avif)$/i.test(path))
      images.add(id);
  }
  return { pages: scenes.length, images: images.size, chars, videos: videos.size };
}
