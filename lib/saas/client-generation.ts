import type { GenerationSessionState } from '@/app/generation-preview/types';
import { resolveSessionDocumentSources } from '@/lib/document/session-sources';
import { loadDocumentBlob } from '@/lib/utils/image-storage';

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
  let text = session.pdfText;
  if (!text) {
    const parts: string[] = [];
    for (const source of resolveSessionDocumentSources(session)) {
      const blob = await loadDocumentBlob(source.storageKey);
      if (!(blob instanceof Blob)) throw new Error('备课资料已失效，请返回首页重新上传');
      const form = new FormData();
      form.set('textOnly', 'true');
      form.append('file', new File([blob], source.name, { type: source.mimeType || blob.type }));
      const parsed = await fetch('/api/extract-document', { method: 'POST', body: form }).catch(
        () => null,
      );
      const extracted = await parsed?.json().catch(() => null);
      if (!parsed?.ok) {
        const reason =
          extracted?.error === 'Invalid string length'
            ? '解析结果过大，请联系管理员'
            : extracted?.error || '请稍后重试';
        throw new Error(`《${source.name}》解析失败：${reason}`);
      }
      if (typeof extracted?.data?.text !== 'string' || !extracted.data.text.trim()) {
        throw new Error(`《${source.name}》未识别到文字，请检查文件是否为扫描件`);
      }
      parts.push(extracted.data.text);
    }
    text = parts.join('\n\n');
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
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requirement: session.requirements.requirement,
      lessonBrief: session.requirements.lessonBrief,
      ...(text
        ? {
            pdfContent: {
              text,
              images: session.pdfImages?.map((image) => image.src) ?? [],
            },
          }
        : {}),
      enableWebSearch: !!session.requirements.webSearch,
      enableImageGeneration: true,
      enableTTS: session.schoolNarrationEnabled === true,
    }),
  });
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Error(body?.error || '无法开始生成');
  return lesson;
}
