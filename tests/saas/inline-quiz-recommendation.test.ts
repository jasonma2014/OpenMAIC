import { expect, it, vi } from 'vitest';
import {
  quizRecommendationInput,
  recommendInlineQuiz,
} from '@/lib/saas/inline-quiz-recommendation';

const input = {
  title: '模型评估',
  objective: '区分调参与评估',
  audience: '本科一年级',
  minutes: 45,
  pages: [
    { id: 'p1', text: '课程导入与学习目标' },
    { id: 'p7', text: '验证集用于调参，测试集用于最终评估。' },
    { id: 'p3', text: '课堂总结与练习' },
  ],
};
const proposal = {
  pageId: 'p7',
  evidence: '测试集用于最终评估',
  reason: '检查是否区分调参与评估。',
  question: {
    prompt: '哪组数据用于最终评估？',
    options: [
      { id: 'a', label: '验证集' },
      { id: 'b', label: '测试集' },
    ],
    correctOptionId: 'b',
    explanation: '验证集用于调参。',
  },
};

it('sends the complete class context and maps a stable host page ID to presentation order', async () => {
  const generate = vi.fn().mockResolvedValue(JSON.stringify(proposal));
  expect(await recommendInlineQuiz(input, generate)).toEqual({
    recommendation: { ...proposal, pageNumber: 2, questionType: 'single' },
    reason: null,
  });
  expect(generate).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify(input)));
});

it('rejects invented pages and quotations from other pages', async () => {
  for (const answer of [
    { ...proposal, pageId: 'missing' },
    { ...proposal, pageId: 'p1' },
  ]) {
    expect(await recommendInlineQuiz(input, async () => JSON.stringify(answer))).toMatchObject({
      recommendation: null,
      reason: 'INSUFFICIENT_EVIDENCE',
    });
  }
});

it('does not invoke the model if the presentation lacks text and returns a fallback on failure', async () => {
  const generate = vi.fn().mockRejectedValue(new Error('offline'));
  expect(
    await recommendInlineQuiz({ ...input, pages: [{ id: 'p1', text: '' }] }, generate),
  ).toMatchObject({
    recommendation: null,
    reason: 'INSUFFICIENT_EVIDENCE',
  });
  expect(generate).not.toHaveBeenCalled();
  expect(await recommendInlineQuiz(input, generate)).toMatchObject({ reason: 'MODEL_UNAVAILABLE' });
  expect(
    quizRecommendationInput.safeParse({ ...input, pages: [input.pages[0], input.pages[0]] })
      .success,
  ).toBe(false);
});
