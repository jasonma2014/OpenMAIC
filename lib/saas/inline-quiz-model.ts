import { z } from 'zod';

export const inlineQuestionSchema = z
  .object({
    prompt: z.string().trim().min(1).max(500),
    options: z
      .array(
        z.object({
          id: z.string().min(1).max(128),
          label: z.string().trim().min(1).max(200),
        }),
      )
      .min(2)
      .max(6),
    correctOptionId: z.string().min(1).max(128),
    explanation: z.string().trim().max(1000).default(''),
  })
  .refine(
    ({ options, correctOptionId }) =>
      new Set(options.map(({ id }) => id)).size === options.length &&
      new Set(options.map(({ label }) => label)).size === options.length &&
      options.some(({ id }) => id === correctOptionId),
    { message: '选项不能重复，且必须选择一个有效的正确选项', path: ['options'] },
  );

export type InlineQuestion = z.infer<typeof inlineQuestionSchema>;
export type RoundStatus = 'OPEN' | 'CLOSED' | 'REVEALED' | 'VOID';
export type RoundAction = 'close' | 'reveal' | 'void';

const targetStatus: Record<RoundAction, RoundStatus> = {
  close: 'CLOSED',
  reveal: 'REVEALED',
  void: 'VOID',
};

export function transitionRound(status: RoundStatus, action: RoundAction): RoundStatus | null {
  const target = targetStatus[action];
  if (status === target) return status;
  if (status === 'VOID') return null;
  if (action === 'void') return target;
  if (status === 'OPEN' && action === 'close') return target;
  if (status === 'CLOSED' && action === 'reveal') return target;
  return null;
}

export function studentQuestion(question: InlineQuestion, status: RoundStatus) {
  const { prompt, options, correctOptionId, explanation } = question;
  return status === 'REVEALED'
    ? { prompt, options, correctOptionId, explanation }
    : { prompt, options };
}

export function summarizeRound(
  question: InlineQuestion,
  eligible: number,
  submissions: readonly string[],
) {
  const counts = new Map(question.options.map(({ id }) => [id, 0]));
  for (const id of submissions) {
    const count = counts.get(id);
    if (count === undefined) throw new Error('Submission does not match the question snapshot');
    counts.set(id, count + 1);
  }
  const submitted = submissions.length;
  const correct = counts.get(question.correctOptionId) ?? 0;
  const percent = (numerator: number, denominator: number) =>
    denominator ? Math.round((numerator / denominator) * 1000) / 10 : null;
  return {
    eligible,
    submitted,
    unanswered: eligible - submitted,
    participation: percent(submitted, eligible),
    accuracy: percent(correct, submitted),
    distribution: question.options.map(({ id, label }) => ({
      id,
      label,
      count: counts.get(id) ?? 0,
      percent: percent(counts.get(id) ?? 0, submitted),
    })),
  };
}
