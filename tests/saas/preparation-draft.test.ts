import { afterEach, expect, it, vi } from 'vitest';
import {
  clearSubmittedDraft,
  lessonTitle,
  pendingPreparation,
  teacherDraftKey,
} from '@/lib/saas/preparation-draft';

afterEach(() => vi.unstubAllGlobals());

it('suggests a short name without breaking Chinese or supplementary characters', () => {
  expect(lessonTitle('  特殊性能钢\r\n' + '案例'.repeat(500))).toBe('特殊性能钢');
  expect(lessonTitle('特殊性能钢。' + '案例'.repeat(500))).toBe('特殊性能钢');
  expect(lessonTitle('钢'.repeat(199) + '🧑‍🏫')).toBe('钢'.repeat(199));
  expect(lessonTitle('钢'.repeat(201))).toHaveLength(200);
});

it('only restores a pending handoff belonging to this teacher, school and session', () => {
  const draftKey = teacherDraftKey('a', 'b');
  const saved = { draftKey, sessionId: 'first', requirements: { requirement: 'steel' } };
  const getItem = vi.fn(() => JSON.stringify(saved));
  vi.stubGlobal('sessionStorage', { getItem });
  expect(pendingPreparation(draftKey, 'first')).toEqual(saved);
  getItem.mockReturnValueOnce('{');
  expect(pendingPreparation(draftKey, 'first')).toBeUndefined();
  expect(pendingPreparation(teacherDraftKey('c', 'b'), 'first')).toBeUndefined();
  expect(pendingPreparation(teacherDraftKey('a', 'c'), 'first')).toBeUndefined();
  expect(pendingPreparation(draftKey, 'second')).toBeUndefined();
  getItem.mockReturnValue(JSON.stringify({ ...saved, schoolLesson: { stageId: 'job' } }));
  expect(pendingPreparation(draftKey, 'first')).toBeUndefined();
});

it('an accepted job does not clear newer changes in another tab', () => {
  const draftKey = teacherDraftKey('a', 'b');
  const removeItem = vi.fn();
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ handoffId: 'first', savedAt: 'now' }),
    removeItem,
  });
  const session = { draftKey, sessionId: 'first', draftSavedAt: 'now' };
  clearSubmittedDraft({ ...session, draftSavedAt: 'old' });
  clearSubmittedDraft({ ...session, sessionId: 'other' });
  expect(removeItem).not.toHaveBeenCalled();
  clearSubmittedDraft(session);
  expect(removeItem).toHaveBeenCalledWith(draftKey);
});
