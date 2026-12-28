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
  try {
    const saved = JSON.parse(
      sessionStorage.getItem('generationSession') ?? 'null',
    ) as GenerationSessionState | null;
    if (
      saved?.draftKey === key &&
      !!saved.sessionId &&
      (id === undefined || saved.sessionId === id) &&
      !saved.schoolLesson &&
      saved.requirements
    )
      return saved;
  } catch {
    // Preserve the text draft even if this tab's session has been lost.
    return undefined;
  }
}

// Read the two stores independently. A tab can still hold the whole unfinished
// lesson when the browser-wide draft is missing or belongs to another tab.
export function readPreparationDraft(key: string) {
  const pending = pendingPreparation(key);
  try {
    const local = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      typeof local?.savedAt === 'string' &&
      typeof local.fields?.requirement === 'string' &&
      (!pending || local.handoffId === pending.sessionId)
    )
      return local;
  } catch {
    // Fall back to this teacher's current in-tab handoff.
  }
  if (!pending?.draftSavedAt) return;
  const { requirement, lessonBrief, interactiveMode } = pending.requirements;
  const sources = pending.documentSources ?? [];
  return {
    savedAt: pending.draftSavedAt,
    handoffId: pending.sessionId,
    fields: { requirement, ...lessonBrief, interactiveMode },
    files: sources.map((source) => source.name),
    fileIds: sources.map((source) => source.id),
    narrationOn: pending.schoolNarrationEnabled,
    selection: pending.selection,
  };
}

// Mirror only editable fields, never provider credentials or document bytes.
export function savePickerEdits(session: GenerationSessionState) {
  if (!session.draftKey || session.schoolLesson) return;
  try {
    const current = JSON.parse(localStorage.getItem(session.draftKey) ?? 'null');
    if (current?.handoffId !== session.sessionId || current.savedAt !== session.draftSavedAt)
      return;
    if (session.documentSources) {
      current.files = session.documentSources.map((source) => source.name);
      current.fileIds = session.documentSources.map((source) => source.id);
    }
    current.selection = session.selection;
    current.narrationOn = session.schoolNarrationEnabled;
    if (session.requirements.lessonBrief)
      current.fields.grade = session.requirements.lessonBrief.grade;
    localStorage.setItem(session.draftKey, JSON.stringify(current));
  } catch {
    // The in-tab copy was already saved.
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
