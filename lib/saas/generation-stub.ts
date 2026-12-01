import type { GenerateClassroomResult } from '@/lib/server/classroom-generation';

/**
 * Deterministic classroom used by the opt-in generation-recovery checks.
 *
 * Only the paid model step is replaced: the job lease, retries, checkpoint,
 * media import, document write, billing context and UI polling all stay real.
 * It is inert unless `SAAS_GENERATION_STUB=1` is set on a non-production
 * server, so a production build can never take this path.
 */
export function isGenerationStubEnabled(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.SAAS_GENERATION_STUB === '1';
}

export function stubGenerationDelayMs(): number {
  const raw = process.env.SAAS_GENERATION_STUB_DELAY_MS?.trim() ?? '';
  if (!/^[0-9]+$/.test(raw)) return 0;
  return Number(raw);
}

/** `E2E_FAULT` in the requirement makes the stub producer fail on demand. */
export function stubShouldFail(requirement: string): boolean {
  return requirement.includes('E2E_FAULT');
}

export async function stubClassroom(
  requirement: string,
  stageId: string,
): Promise<{ stage: GenerateClassroomResult['stage']; scenes: GenerateClassroomResult['scenes'] }> {
  const delay = stubGenerationDelayMs();
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  if (stubShouldFail(requirement)) throw new Error('Stub generation failed on purpose (E2E_FAULT)');
  const now = Date.now();
  return {
    stage: { id: stageId, name: '生成任务验收示例课', createdAt: now, updatedAt: now },
    scenes: [
      {
        id: `${stageId}-stub-1`,
        stageId,
        type: 'quiz',
        title: '随堂练习',
        order: 0,
        content: {
          type: 'quiz',
          questions: [
            {
              id: 'stub-q1',
              type: 'single',
              question: '这份课件由哪条生成任务创建？',
              options: [
                { value: 'A', label: '后台队列任务' },
                { value: 'B', label: '浏览器直连' },
              ],
              answer: ['A'],
            },
          ],
        },
        actions: [{ id: 'stub-speech-1', type: 'speech', text: '这节课由后台生成任务创建。' }],
      },
    ] as GenerateClassroomResult['scenes'],
  };
}
