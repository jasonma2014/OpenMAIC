import { lessonQuote } from './lesson-credits';
import type { GenerationSessionState } from '@/app/generation-preview/types';
import { resolveSessionDocumentSources } from '@/lib/document/session-sources';

export type SchoolLessonDetails = {
  classGroupId: string;
  title: string;
  grade: string;
  subject: string;
};

/**
 * Explicitly starts a freshly prepared school lesson.
 *
 * Only call this from a teacher click (the class picker's submit button).
 * Opening a record, refreshing, or returning to a progress page must use GET
 * and never call this helper, so revisiting a lesson cannot start another
 * generation or spend credit again.
 */
export async function startSchoolLessonGeneration(
  details: SchoolLessonDetails,
  session: GenerationSessionState,
): Promise<NonNullable<GenerationSessionState['schoolLesson']>> {
  const text = session.pdfText;
  if (!text && resolveSessionDocumentSources(session).length) {
    throw new Error('请先完成教材解析后再开始备课。');
  }
  // A failed attachment must not leave an empty lesson in the class.
  const created = await fetch('/api/saas/school', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'prepare-lesson', ...details }),
  });
  const lesson = await created.json();
  if (!created.ok || !lesson?.stageId) throw new Error(lesson?.error || '创建课程失败');
  const url = `/api/saas/lessons/${encodeURIComponent(lesson.stageId)}/generation`;
  const options = {
    lessonBrief: session.requirements.lessonBrief,
    requirement: session.requirements.requirement,
    enableImageGeneration: true,
    enableTTS: session.schoolNarrationEnabled === true,
  };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...options,
      maxPoints: lessonQuote(options).max,
      ...(text
        ? {
            pdfContent: {
              text,
              images: session.pdfImages?.map((image) => image.src) ?? [],
            },
          }
        : {}),
      enableWebSearch: !!session.requirements.webSearch,
    }),
  });
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Error(body?.error || '无法开始生成');
  return lesson;
}
