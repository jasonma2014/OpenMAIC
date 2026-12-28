import type { GenerationSessionState } from '@/app/generation-preview/types';

export interface LessonSelection {
  title?: string;
  classGroupId?: string;
  subject?: string;
}

export function lessonTitle(requirement: string) {
  const firstLine = requirement.trim().split(/[\r\n]/, 1)[0];
  const title =
    firstLine.length > 200 ? firstLine.split(/[。！？；]/, 1)[0] || firstLine : firstLine;
  return title
    .slice(0, 200)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();
}

export function teacherDraftKey(orgId: string, userId: string) {
  return JSON.stringify(['teacher-brief-v1', orgId, userId]);
}

// Only resume the matching teacher's unfinished handoff in this tab.
export function pendingPreparation(key: string, id?: string) {
  if (!id) return;
  try {
    const saved = JSON.parse(
      sessionStorage.getItem('generationSession') ?? 'null',
    ) as GenerationSessionState | null;
    if (
      saved?.draftKey === key &&
      saved.sessionId === id &&
      !saved.schoolLesson &&
      saved.requirements
    )
      return saved;
  } catch {
    // Preserve the text draft even if this tab's session has been lost.
    return undefined;
  }
}

export function clearSubmittedDraft(
  session: Pick<GenerationSessionState, 'sessionId' | 'draftKey' | 'draftSavedAt'>,
) {
  if (!session.draftKey) return;
  try {
    const current = JSON.parse(localStorage.getItem(session.draftKey) ?? 'null');
    if (current?.handoffId === session.sessionId && current.savedAt === session.draftSavedAt)
      localStorage.removeItem(session.draftKey);
  } catch {
    // Generation has already started. Storage errors must not prompt another POST.
  }
}
