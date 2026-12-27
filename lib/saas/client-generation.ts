import type { GenerationSessionState } from '@/app/generation-preview/types';
import { resolveSessionDocumentSources } from '@/lib/document/session-sources';
import { loadDocumentBlob } from '@/lib/utils/image-storage';

/**
 * Explicitly starts a freshly prepared school lesson.
 *
 * Only call this from a teacher click (the class picker's submit button).
 * Opening a record, refreshing, or returning to a progress page must use GET
 * and never call this helper, so revisiting a lesson cannot start another
 * generation or spend credit again.
 */
export async function startSchoolLessonGeneration(
  stageId: string,
  session: GenerationSessionState,
): Promise<void> {
  const url = `/api/saas/lessons/${encodeURIComponent(stageId)}/generation`;
  let text = session.pdfText;
  if (!text) {
    const parts: string[] = [];
    for (const source of resolveSessionDocumentSources(session)) {
      const blob = await loadDocumentBlob(source.storageKey);
      if (!(blob instanceof Blob)) throw new Error('备课资料已失效，请返回首页重新上传');
      const form = new FormData();
      form.append('file', new File([blob], source.name, { type: source.mimeType || blob.type }));
      const parsed = await fetch('/api/extract-document', { method: 'POST', body: form });
      const extracted = await parsed.json();
      if (!parsed.ok || !extracted.data?.text)
        throw new Error(extracted.error || '资料解析失败');
      parts.push(extracted.data.text);
    }
    text = parts.join('\n\n');
  }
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
}
