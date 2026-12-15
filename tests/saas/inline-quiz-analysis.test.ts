import { expect, it, vi } from 'vitest';
import { analyzeInlineQuiz } from '@/lib/saas/inline-quiz-analysis';

const input = {
  prompt: '调参完成后用哪一组数据评估？',
  correctOptionId: 'test',
  choices: [
    { id: 'validation', label: '验证集', count: 1 },
    { id: 'test', label: '测试集', count: 1 },
  ],
  submitted: 2,
  pageText: '验证集用于调参，测试集留作最终评估。',
};

it('uses aggregate choices and checks the quoted evidence against the lesson', async () => {
  const draft = {
    possibleCause: '可能混淆调参与最终评估。',
    evidence: '测试集留作最终评估',
    reteachingSuggestion: '回到图示，对照两个阶段所用的数据集。',
  };
  const generate = vi.fn().mockResolvedValue(JSON.stringify(draft));
  expect(await analyzeInlineQuiz(input, generate)).toEqual({ draft, reason: null });
  expect(generate).toHaveBeenCalledWith(expect.stringContaining('"label":"验证集","count":1'));
  const hallucination = vi
    .fn()
    .mockResolvedValue(JSON.stringify({ ...draft, evidence: '课件没有这句' }));
  expect(await analyzeInlineQuiz(input, hallucination)).toMatchObject({
    draft: null,
    reason: 'MODEL_UNAVAILABLE',
  });
});

it('skips calling the model for insufficient data and handles model failure', async () => {
  const generate = vi.fn().mockRejectedValue(new Error('offline'));
  expect(await analyzeInlineQuiz({ ...input, submitted: 1 }, generate)).toMatchObject({
    draft: null,
    reason: 'INSUFFICIENT_EVIDENCE',
  });
  expect(generate).not.toHaveBeenCalled();
  expect(await analyzeInlineQuiz(input, generate)).toMatchObject({
    draft: null,
    reason: 'MODEL_UNAVAILABLE',
  });
});
