import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '@openmaic/generation';
import type { Action } from '@/lib/types/action';
import { fitPageNarration, lessonMinutes, pageNarrationBudget } from '@/lib/server/lesson-timing';

const page = (type: SceneOutline['type']): SceneOutline => ({
  id: type,
  type,
  title: '钢',
  description: '',
  keyPoints: [],
  order: 1,
});
const speech = (size: number): Action => ({ id: 's', type: 'speech', text: '钢'.repeat(size) });

describe('school narration timing', () => {
  it.each([
    ['5 分钟微课', 5],
    ['五分钟微课', 5],
    ['四十五分钟', 45],
    ['两课时', 90],
    ['-5 分钟', undefined],
    ['5分钟到10分钟', undefined],
    ['５分钟', 5],
    ['5', 5],
    ['90 min', 90],
    ['1小时15分钟', 75],
    ['2课时', 90],
    ['1 学时（40分钟）', 40],
    ['', undefined],
    ['0 分钟', undefined],
    ['5–10分钟', undefined],
    ['第2课', undefined],
  ])('reads %s', (input, expected) => expect(lessonMinutes(input)).toBe(expected));

  it('balances a five-minute lesson, including previously saved speech on recovery', () => {
    const pages = [
      page('slide'),
      page('interactive'),
      page('interactive'),
      page('slide'),
      page('quiz'),
    ];
    const done: { actions: Action[] }[] = [];
    const targets = pages.map((_, index) => {
      const { target } = pageNarrationBudget(5, pages.slice(index), done, true);
      done.push({ actions: [speech(index === 0 ? 370 : target)] });
      return target;
    });
    expect(targets).toEqual([334, 324, 324, 324, 113]);
    expect(370 + targets.slice(1).reduce((a, b) => a + b, 0)).toBe(1455);
    expect(pageNarrationBudget(5, [page('slide')], [], false).target).toBe(728);
  });

  it('edits just speech in place in the sequence, before synthesis', async () => {
    const budget = pageNarrationBudget(1, [page('slide')], [], true);
    const cue: Action = { id: 'pointer', type: 'laser', elementId: 'axis' };
    const actions: Action[] = [speech(250), cue, { ...speech(250), id: 'last' }];
    const revised = ['起'.repeat(140), '结'.repeat(151)];
    const call = vi.fn().mockResolvedValue(JSON.stringify(revised));
    expect(await fitPageNarration(actions, budget, call)).toEqual([
      { ...actions[0], text: revised[0] },
      cue,
      { ...actions[2], text: revised[1] },
    ]);
    expect(call).toHaveBeenCalledTimes(1);
    expect(actions[0]).toEqual(speech(250));
  });

  it('skips good scripts and rejects missing, blank, or worse rewrites', async () => {
    const budget = pageNarrationBudget(1, [page('slide')], [], true);
    const call = vi.fn();
    const good = [speech(288)];
    expect(await fitPageNarration(good, budget, call)).toBe(good);
    expect(call).not.toHaveBeenCalled();
    const short = [speech(100)];
    for (const response of ['broken', '[]', '[" "]', '["a","b"]', '["短"]']) {
      call.mockResolvedValueOnce(response);
      expect(await fitPageNarration(short, budget, call)).toBe(short);
    }
    call.mockResolvedValueOnce(JSON.stringify(['钢'.repeat(290)]));
    expect(await fitPageNarration(short, budget, call)).toEqual([speech(290)]);
  });
});
