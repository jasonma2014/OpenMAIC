import { describe, expect, it } from 'vitest';
import {
  inlineQuestionSchema,
  studentQuestion,
  summarizeRound,
  transitionRound,
} from '@/lib/saas/inline-quiz-model';

const question = {
  prompt: '哪一组数据用于最终评估？',
  options: [
    { id: 'a', label: '训练集' },
    { id: 'b', label: '测试集' },
  ],
  correctOptionId: 'b',
  explanation: '测试集用于最终评估。',
};

describe('inline quiz rules', () => {
  it('validates options and keeps the answer stable when they are reordered', () => {
    const reordered = { ...question, options: [...question.options].reverse() };
    expect(inlineQuestionSchema.parse(reordered).correctOptionId).toBe('b');
    expect(inlineQuestionSchema.safeParse({ ...question, correctOptionId: 'c' }).success).toBe(
      false,
    );
    expect(
      inlineQuestionSchema.safeParse({
        ...question,
        options: [
          { id: 'a', label: '训练集' },
          { id: 'b', label: ' 训练集 ' },
        ],
      }).success,
    ).toBe(false);
  });

  it('allows closing, revealing and voiding in order and accepts identical retries', () => {
    expect(transitionRound('OPEN', 'reveal')).toBeNull();
    expect(transitionRound('OPEN', 'close')).toBe('CLOSED');
    expect(transitionRound('CLOSED', 'close')).toBe('CLOSED');
    expect(transitionRound('CLOSED', 'reveal')).toBe('REVEALED');
    expect(transitionRound('REVEALED', 'void')).toBe('VOID');
    expect(transitionRound('VOID', 'reveal')).toBeNull();
  });

  it('withholds the private fields until the teacher reveals the answer', () => {
    for (const status of ['OPEN', 'CLOSED', 'VOID'] as const) {
      expect(studentQuestion(question, status)).toEqual({
        prompt: question.prompt,
        options: question.options,
      });
    }
    expect(studentQuestion(question, 'REVEALED')).toEqual(question);
  });

  it('uses separate denominators for participation and correctness', () => {
    expect(summarizeRound(question, 3, ['a', 'b'])).toMatchObject({
      submitted: 2,
      unanswered: 1,
      participation: 66.7,
      accuracy: 50,
    });
    expect(summarizeRound(question, 3, [])).toMatchObject({
      submitted: 0,
      unanswered: 3,
      participation: 0,
      accuracy: null,
    });
  });
});
