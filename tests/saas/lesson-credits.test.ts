import { expect, it } from 'vitest';
import {
  lessonQuote,
  measureDelivery,
  settleCredits,
  formatPoints,
} from '@/lib/saas/lesson-credits';

const options = { requirement: '备课', enableTTS: true, enableImageGeneration: true };
it('converts wallets without dropping existing sub-point balances and quotes the requested lesson', () => {
  expect(formatPoints(1000)).toBe('10');
  expect(formatPoints(321)).toBe('3.21');
  expect(lessonQuote(options)).toMatchObject({ estimated: 84, max: 168 });
  expect(lessonQuote({ ...options, enableTTS: false })).toMatchObject({ estimated: 24, max: 48 });
  expect(lessonQuote({ ...options, requirement: '制作12页', enableTTS: false })).toMatchObject({
    estimated: 36,
    max: 72,
  });
  expect(lessonQuote({ ...options, lessonBrief: { periods: '20分钟' } })).toMatchObject({
    estimated: 120,
    max: 240,
  });
});
it('rounds partial audio once before applying the authorized ceiling', () => {
  const hold = { ...lessonQuote(options), state: 'held' as const };
  expect(settleCredits(hold, { pages: 5, images: 0, chars: 201, videos: 0 })).toMatchObject({
    actual: 12,
    rounding: 0.995,
  });
  expect(settleCredits(hold, { pages: 100, images: 0, chars: 0, videos: 0 })).toMatchObject({
    actual: 168,
    subtotal: 200,
  });
  expect(lessonQuote({ ...options, requirement: '请讲解第18页的例题' }).planned.pages).toBe(8);
});
it('counts delivered assets only and rounds once for the whole lesson', () => {
  const speech = { type: 'speech', text: '你好', audioUrl: '/audio/one' };
  const scenes = [
    {
      actions: [
        speech,
        speech,
        { ...speech, audioUrl: '/audio/missing' },
        { ...speech, audioUrl: '/audio/two' },
      ],
    },
  ];
  const assets = {
    '/audio/one': 'one',
    '/audio/two': 'two',
    '/media/pic.png': 'pic',
    '/media/copy.png': 'pic',
    '/original.png': 'teacher',
  };
  const delivery = measureDelivery(options, scenes, assets);
  expect(delivery).toEqual({ pages: 1, chars: 8, images: 1, videos: 0 });
  expect(measureDelivery({ ...options, enableTTS: false }, scenes, assets).chars).toBe(0);
  const held = { ...lessonQuote(options), state: 'held' as const };
  expect(settleCredits(held, delivery)).toMatchObject({ actual: 4 });
  expect(settleCredits(held, { pages: 8, images: 5, chars: 8426, videos: 0 })).toMatchObject({
    actual: 64,
  });
  expect(() => settleCredits(settleCredits(held, delivery), delivery)).toThrow();
});
